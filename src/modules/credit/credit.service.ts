import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  ApplicationDecision,
  ApplicationDocument,
  ApplicationDocumentRequest,
  ApplicationGuarantor,
  ApplicationRecommendation,
  ApplicationStatusEvent,
  CreditProduct,
  Disbursement,
  EligibilityEvaluation,
  File,
  InterestAccrual,
  Loan,
  LoanApplication,
  LoanInstallment,
  Member,
  PaymentAllocation,
  PaymentExtensionRequest,
  PaymentReceipt,
} from '../../entities'
import {
  CoreMemberStatus,
  CreditApplicationStatus,
  CreditInstallmentStatus,
  CreditLoanStatus,
  FinancePaymentStatus,
} from '../../entities/enums'
import { normalizeCreditAuthorities } from '../../entities/core/SystemConfiguration'
import { normalizeCommitteeVotes } from '../../entities/credit/LoanApplication'
import { AppError } from '../../utils/AppError'
import { decryptPii, hmacHex } from '../../utils/crypto'
import { auditService } from '../audit/audit.service'
import type { AuditContext } from '../audit/audit.context'
import { configurationService } from '../configuration/configuration.service'
import { notificationsService } from '../notifications/notifications.dispatch'
import {
  assertPeriodOpen,
  beginIdempotency,
  cashBalance,
  completeIdempotency,
  createJournalEntry,
  getFundAccounts,
  getFundForUpdate,
  lockAssociation,
  memberSavingsBalance,
  nextEntryNumber,
  nextReceiptNumber,
  type FundAccountSet,
} from '../finance/ledger.service'
import {
  centsToMoney,
  medioPagoFor,
  moneyToCents,
  todayIso,
} from '../finance/finance.constants'
import {
  addDaysIso,
  addMonthsIso,
  buildSchedule,
  CREDIT_ACCOUNT_CODES,
  fullMonthsBetween,
  modalityAmortizationMethod,
  periodicRateFor,
  principalFromPaymentCapacity,
} from './credit.constants'
import {
  CREDIT_CHECKLIST_LABELS,
  CREDIT_CHECKLIST_TYPES,
  CREDIT_SIGNED_DOCUMENT_LABELS,
  CREDIT_SIGNED_DOCUMENT_TYPES,
  type AccrualSimulationInput,
  type CommitteeDecisionInput,
  type CommitteeReviewInput,
  type ManagementReviewInput,
  type ReceiveWindowApplicationInput,
  type CreateApplicationInput,
  type CreateExtensionRequestInput,
  type CreatePolicyInput,
  type DecisionInput,
  type DisburseInput,
  type EvaluateApplicationInput,
  type EvaluateEligibilityInput,
  type ListApplicationsQuery,
  type ListExtensionRequestsQuery,
  type ListLoansQuery,
  type ListNominaQuery,
  type LoanPaymentInput,
  type PolicyStatusInput,
  type PresidencyDecisionInput,
  type RecommendationInput,
  type RegisterApplicationDocumentInput,
  type RequestDocumentsInput,
  type ReviewExtensionRequestInput,
  type SubmitOfficialCreditRequestInput,
  type UpdateApplicationInput,
  type UpdatePolicyInput,
  type UploadSignedDocumentInput,
} from './credit.schema'

// ---------------------------------------------------------------------------
// Tipos internos
// ---------------------------------------------------------------------------

type PolicyRow = {
  id: string
  product_id: string
  version: number
  effective_from: string
  effective_to: string | null
  min_membership_months: number
  min_contribution_months: number
  contribution_lookback_months: number
  max_pending_contribution_periods: number
  max_missed_contribution_periods: number
  max_active_loans: number
  min_amount: string
  max_amount: string | null
  modalidad_pago: string
  min_term_months: number
  max_term_months: number
  allowed_term_months: unknown
  interest_rate_percent: string
  interest_rate_period: string
  rate_convention: string
  amortization_method: string
  payment_frequency_months: number
  limit_by_savings: boolean
  savings_multiplier: string | null
  limit_by_payment_capacity: boolean
  payment_capacity_ratio: string
  limit_by_history: boolean
  first_credit_limit_ratio: string
  late_history_limit_ratio: string
  require_guarantor: boolean
  allow_prepayment: boolean
  block_if_loan_overdue: boolean
  requires_separate_approval: boolean
  created_by: string | null
  created_at: Date | string
  product_code: string
  product_name: string
  product_description: string | null
  product_active: boolean
}

type MemberRow = {
  id: string
  member_code: string
  given_names: string
  family_names: string
  status: CoreMemberStatus
  joined_on: string
  association_id: string
}

type EligibilityReason = {
  code: string
  message: string
  field?: string
}

type PolicySnapshot = {
  id: string
  productId: string
  productCode: string
  productName: string
  version: number
  effectiveFrom: string
  effectiveTo: string | null
  minMembershipMonths: number
  minContributionMonths: number
  contributionLookbackMonths: number
  maxPendingContributionPeriods: number
  maxMissedContributionPeriods: number
  maxActiveLoans: number
  minAmount: string
  maxAmount: string | null
  modalidadPago: string
  minTermMonths: number
  maxTermMonths: number
  interestRatePercent: string
  interestRatePeriod: string
  rateConvention: string
  amortizationMethod: string
  paymentFrequencyMonths: number
  limitBySavings: boolean
  savingsMultiplier: string | null
  limitByPaymentCapacity: boolean
  paymentCapacityRatio: string
  limitByHistory: boolean
  firstCreditLimitRatio: string
  lateHistoryLimitRatio: string
  requireGuarantor: boolean
  allowPrepayment: boolean
  blockIfLoanOverdue: boolean
  requiresSeparateApproval: boolean
}

type EligibilityResult = {
  evaluationId: string | null
  eligible: boolean
  cutoffDate: string
  member: {
    id: string
    memberCode: string
    name: string
    status: CoreMemberStatus
    joinedOn: string
  }
  policy: ReturnType<typeof policyDto>
  metrics: {
    membershipMonths: number
    paidContributionPeriods: number
    pendingPeriods: number
    countedMisses: number
    activeLoans: number
    totalLoans: number
    overdueLoans: number
    creditHistory: string
    savingsBalance: string
    monthlyIncome: string | null
    monthlyExpenses: string | null
    monthlyDebts: string | null
    monthlyNetCapacity: string | null
    termMonths: number
    periods: number
  }
  limits: {
    policyMaximum: string | null
    bySavings: string | null
    byCapacity: string | null
    byHistory: string | null
    finalMaximum: string
  }
  requestedAmount: string | null
  reasons: EligibilityReason[]
}

type ApplicationRow = {
  id: string
  application_code: string
  member_id: string
  member_code: string
  given_names: string
  family_names: string
  member_status: CoreMemberStatus
  policy_version_id: string
  amount_requested: string
  term_months: number
  purpose: string
  income_monthly: string | null
  expenses_monthly: string | null
  debts_monthly: string | null
  status: CreditApplicationStatus
  modalidad_pago: string
  recommended_amount: string | null
  eligible_maximum_snapshot: string | null
  public_observations: string | null
  private_observations: string | null
  acta_numero: string | null
  acta_ciudad: string | null
  acta_fecha_reunion: string | null
  acta_hora_inicio: string | null
  acta_hora_fin: string | null
  credito_gastos_administrativos: string | null
  credito_desgravamen: string | null
  descripcion_prenda: string | null
  credito_autoridades: unknown
  votacion_comite: unknown
  created_at: Date | string
  submitted_at: Date | string | null
  updated_at: Date | string
  version: number
  product_id: string
  product_code: string
  product_name: string
}

type LoanRow = {
  id: string
  loan_number: string
  application_id: string
  member_id: string
  member_code: string
  given_names: string
  family_names: string
  policy_version_id: string
  fund_id: string
  fund_code: string
  fund_name: string
  disbursement_id: string | null
  principal_original: string
  principal_outstanding: string
  interest_outstanding: string
  interest_rate_percent: string
  tasa_interes_aplicada: string
  rate_period: string
  rate_convention: string
  amortization_method: string
  payment_frequency_months: number
  term_months: number
  status: CreditLoanStatus
  modalidad_pago: string
  disbursed_on: string | null
  maturity_on: string | null
  schedule_version: number
  version: number
  created_at: Date | string
}

type InstallmentRow = {
  id: string
  loan_id: string
  schedule_version: number
  installment_no: number
  due_on: string
  opening_principal: string
  planned_principal: string
  planned_interest: string
  planned_payment: string
  paid_principal: string
  paid_interest: string
  status: CreditInstallmentStatus
  extension_id: string | null
  extension_status: string | null
  extension_reason: string | null
  extension_requested_due_on: string | null
  extension_review_note: string | null
  extension_requested_at: Date | string | null
  extension_reviewed_at: Date | string | null
}

type AccrualRow = {
  id: string
  loan_id: string
  installment_id: string | null
  accrual_kind: string
  period_start: string
  period_end: string
  due_on: string
  opening_principal: string
  rate_applied_percent: string
  accrued_amount: string
  paid_amount: string
  status: string
  posted_entry_id: string | null
  entry_number: string | null
}

type ReceiptRow = {
  id: string
  receipt_number: string
  payment_kind: string
  gross_amount: string
  payment_method: string
  medio_pago: string
  capital_amount: string
  interest_amount: string
  penalty_amount: string
  external_reference: string | null
  received_on: string
  status: FinancePaymentStatus
  created_at: Date | string
  confirmed_at: Date | string | null
  member_id: string
  member_code: string
  given_names: string
  family_names: string
  fund_code: string
  fund_name: string
  currency: string
  journal_entry_id: string | null
  entry_number: string | null
  booked_on: string | null
  entry_description: string | null
  loan_id: string | null
  loan_number: string | null
}

function actorRoleFromContext(context: AuditContext): string | null {
  const roles = context.actorRoles
    .map((role) => role.trim())
    .filter(Boolean)
    .sort()
  return roles.length > 0 ? roles.join(',').slice(0, 80) : null
}

const ALLOWED_MEMBER_STATUSES = new Set<CoreMemberStatus>([CoreMemberStatus.ACTIVE])
const OPERATING_LOAN_STATUSES = new Set<CreditLoanStatus>([
  CreditLoanStatus.ACTIVE,
  CreditLoanStatus.OVERDUE,
])

/** Regla oficial del dictamen de viabilidad para la Solicitud de Crédito. */
const OFFICIAL_MIN_MEMBERSHIP_MONTHS = 3

type MemberViability = {
  viable: boolean
  reasons: string[]
  memberStatus: CoreMemberStatus
  joinedOn: string
  monthsAsMember: number
  minMembershipMonths: number
  savingsTotal: string
  hasSavings: boolean
  paidDues: string
  expectedDues: string
  paidDuesCount: number
  pendingDues: number
  overdueDues: number
  activeLoans: number
  activeOrApprovedLoans: number
  overdueLoans: number
  overdueInstallments: number
}

type MemberSolvency = {
  antiguedadMeses: number
  cumpleAntiguedad: boolean
  ahorroAcumulado: number
  aportesPendientesCount: number
  aportesAlDia: boolean
  multasPendientesCount: number
  multasPendientesTotal: number
  sinMultas: boolean
  creditosActivosCount: number
  saldoDeudaTotal: number
  cuotasVencidasCount: number
  sinMora: boolean
  dictamenAutomatico: 'APTO' | 'CON_OBSERVACIONES'
}

const CREDIT_DOCUMENT_STORAGE_ROOT =
  process.env.CREDIT_DOCUMENTS_DIR?.trim() ||
  path.join(process.cwd(), 'storage', 'credit-documents')
const MAX_CREDIT_DOCUMENT_BYTES = 5 * 1024 * 1024
const SIGNED_DOCUMENT_TYPE = 'solicitud_firmada'

const OFFICIAL_APPLICATION_STATUSES: CreditApplicationStatus[] = [
  CreditApplicationStatus.PENDIENTE_COMITE,
  CreditApplicationStatus.APROBADO_COMITE,
  CreditApplicationStatus.APROBADO_PRESIDENCIA,
  CreditApplicationStatus.DESEMBOLSADO,
]

/** Días hábiles del Comité de Crédito: lunes a jueves, hora de Ecuador. */
function assertCommitteeBusinessDay(): void {
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Guayaquil',
    weekday: 'short',
  }).format(new Date())
  if (weekday === 'Fri' || weekday === 'Sat' || weekday === 'Sun') {
    throw new AppError(
      409,
      'COMMITTEE_OUTSIDE_BUSINESS_DAYS',
      'El Comité de Crédito sesiona únicamente de lunes a jueves (hora de Ecuador). Registra la decisión en un día hábil del Comité.',
    )
  }
}

type UploadedDocumentPayload = {
  fileName?: string
  contentType?: string
  contentBase64?: string
}

function decodeUploadedDocument(
  input: UploadedDocumentPayload,
  folder: string,
): {
  buffer: Buffer
  objectKey: string
  absolutePath: string
  sha256: string
  retentionUntil: string
  fileName: string
  contentType: string
} | null {
  if (!input.contentBase64 || !input.fileName || !input.contentType) return null
  const encoded = input.contentBase64.replace(/^data:[^;]+;base64,/, '')
  const buffer = Buffer.from(encoded, 'base64')
  if (buffer.length === 0 || buffer.length > MAX_CREDIT_DOCUMENT_BYTES) {
    throw new AppError(
      422,
      'DOCUMENT_SIZE_INVALID',
      `El archivo debe tener entre 1 byte y ${(MAX_CREDIT_DOCUMENT_BYTES / 1024).toFixed(0)} KB.`,
    )
  }
  const safeName =
    path
      .basename(input.fileName)
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .slice(-160) || 'documento'
  const objectKey = `${folder}/${randomBytes(16).toString('hex')}-${safeName}`
  const absolutePath = path.join(CREDIT_DOCUMENT_STORAGE_ROOT, objectKey)
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  const retention = new Date()
  retention.setUTCFullYear(retention.getUTCFullYear() + 7)
  return {
    buffer,
    objectKey,
    absolutePath,
    sha256,
    retentionUntil: retention.toISOString().slice(0, 10),
    fileName: input.fileName.trim(),
    contentType: input.contentType,
  }
}

async function persistUploadedFile(
  manager: EntityManager,
  input: {
    associationId: string
    memberId: string
    uploadedBy: string
    file: NonNullable<ReturnType<typeof decodeUploadedDocument>>
  },
): Promise<string> {
  await fs.mkdir(path.dirname(input.file.absolutePath), { recursive: true })
  await fs.writeFile(input.file.absolutePath, input.file.buffer)
  const fileRepo = manager.getRepository(File)
  const created = await manager.save(
    fileRepo.create({
      associationId: input.associationId,
      ownerMemberId: input.memberId,
      uploadedBy: input.uploadedBy,
      objectKey: input.file.objectKey,
      originalFilename: input.file.fileName,
      contentType: input.file.contentType,
      byteSize: String(input.file.buffer.length),
      sha256: input.file.sha256,
      classification: 'confidential',
      malwareScanStatus: 'clean',
      encryptionKeyRef: null,
      retentionUntil: input.file.retentionUntil,
      deletedAt: null,
    }),
  )
  return created.id
}

type ExtensionRow = {
  id: string
  loan_id: string
  loan_number: string
  installment_id: string
  installment_no: number
  due_on: string
  member_id: string
  member_code: string
  given_names: string
  family_names: string
  reason: string
  document_file_id: string | null
  document_reference: string | null
  requested_due_on: string | null
  status: string
  requested_by: string | null
  requested_at: Date | string
  reviewed_by: string | null
  reviewed_at: Date | string | null
  review_note: string | null
}

function dateOnly(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function isoDateTime(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function money(value: unknown): string {
  return centsToMoney(moneyToCents(value as string | number | null | undefined))
}

function fullName(row: { given_names: string; family_names: string }): string {
  return `${row.given_names} ${row.family_names}`.trim()
}

function amountValue(value: string | null | undefined): string | null {
  return value === null || value === undefined ? null : money(value)
}

/** Tasa porcentual mensual congelada en el crédito (numeric(5,2)). */
function creditRate(value: unknown): string {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed.toFixed(2) : '0.00'
}

function reason(
  code: string,
  message: string,
  field?: string,
): EligibilityReason {
  return field ? { code, message, field } : { code, message }
}

function policySnapshot(row: PolicyRow): PolicySnapshot {
  return {
    id: row.id,
    productId: row.product_id,
    productCode: row.product_code,
    productName: row.product_name,
    version: row.version,
    effectiveFrom: dateOnly(row.effective_from),
    effectiveTo: row.effective_to ? dateOnly(row.effective_to) : null,
    minMembershipMonths: row.min_membership_months,
    minContributionMonths: row.min_contribution_months,
    contributionLookbackMonths: row.contribution_lookback_months,
    maxPendingContributionPeriods: row.max_pending_contribution_periods,
    maxMissedContributionPeriods: row.max_missed_contribution_periods,
    maxActiveLoans: row.max_active_loans,
    minAmount: money(row.min_amount),
    maxAmount: row.max_amount === null ? null : money(row.max_amount),
    modalidadPago: row.modalidad_pago,
    minTermMonths: row.min_term_months,
    maxTermMonths: row.max_term_months,
    interestRatePercent: row.interest_rate_percent,
    interestRatePeriod: row.interest_rate_period,
    rateConvention: row.rate_convention,
    amortizationMethod: row.amortization_method,
    paymentFrequencyMonths: row.payment_frequency_months,
    limitBySavings: row.limit_by_savings,
    savingsMultiplier: row.savings_multiplier,
    limitByPaymentCapacity: row.limit_by_payment_capacity,
    paymentCapacityRatio: row.payment_capacity_ratio,
    limitByHistory: row.limit_by_history,
    firstCreditLimitRatio: row.first_credit_limit_ratio,
    lateHistoryLimitRatio: row.late_history_limit_ratio,
    requireGuarantor: row.require_guarantor,
    allowPrepayment: row.allow_prepayment,
    blockIfLoanOverdue: row.block_if_loan_overdue,
    requiresSeparateApproval: row.requires_separate_approval,
  }
}

function policyDto(row: PolicyRow) {
  return {
    ...policySnapshot(row),
    active: row.product_active,
    description: row.product_description,
    createdAt: isoDateTime(row.created_at),
  }
}

function isPolicyEffective(row: PolicyRow, onDate: string): boolean {
  if (!row.product_active) return false
  if (dateOnly(row.effective_from) > onDate) return false
  if (row.effective_to && dateOnly(row.effective_to) < onDate) return false
  return true
}

function allowedTerms(row: PolicyRow): number[] | null {
  if (!Array.isArray(row.allowed_term_months)) return null
  const values = row.allowed_term_months
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0)
  return values.length > 0 ? values : null
}

// ---------------------------------------------------------------------------
// Servicio
// ---------------------------------------------------------------------------

class CreditService {
  // ----------------------------- Políticas --------------------------------

  async listPolicies(associationId: string) {
    const rows = await AppDataSource.query<Array<PolicyRow & { product_created_at: Date | string }>>(
      `SELECT product.code AS product_code,
              product.name AS product_name,
              product.description AS product_description,
              product.active AS product_active,
              product.created_at AS product_created_at,
              version.*
         FROM credit.credit_products product
         LEFT JOIN LATERAL (
           SELECT policy.*
             FROM credit.credit_policy_versions policy
            WHERE policy.product_id = product.id
            ORDER BY policy.effective_from DESC, policy.version DESC
            LIMIT 1
         ) version ON true
        WHERE product.association_id = $1
        ORDER BY product.code ASC`,
      [associationId],
    )

    return rows
      .filter((row) => row.id)
      .map((row) => ({
        id: row.product_id,
        code: row.product_code,
        name: row.product_name,
        description: row.product_description,
        active: row.product_active,
        createdAt: isoDateTime(row.product_created_at),
        policy: policyDto(row),
      }))
  }

  async getPolicy(associationId: string, policyId: string): Promise<PolicyRow> {
    const row = await this.loadPolicyRow(AppDataSource.manager, policyId, associationId)
    if (!row) {
      throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
    }

    return row
  }

  async createPolicy(
    associationId: string,
    input: CreatePolicyInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const existing = await manager.findOne(CreditProduct, {
        where: { associationId, code: input.code },
      })

      if (existing) {
        throw new AppError(
          409,
          'CREDIT_PRODUCT_CODE_EXISTS',
          `Ya existe un producto de crédito con el código "${input.code}".`,
        )
      }

      const product = await manager.save(
        manager.create(CreditProduct, {
          associationId,
          code: input.code,
          name: input.name,
          description: input.description ?? null,
          active: input.active,
        }),
      )

      const effectiveFrom = input.effectiveFrom ?? todayIso()
      const policyId = await this.insertPolicyVersion(manager, {
        productId: product.id,
        version: 1,
        effectiveFrom,
        effectiveTo: null,
        fields: input,
        createdBy: context.actorUserId,
      })

      return { productId: product.id, policyId }
    })

    const policy = await this.getPolicy(associationId, result.policyId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.policy_created',
      entitySchema: 'credit',
      entityTable: 'credit_policy_versions',
      entityId: result.policyId,
      after: policySnapshot(policy),
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return { productId: result.productId, policy: policyDto(policy) }
  }

  async updatePolicy(
    associationId: string,
    policyId: string,
    input: UpdatePolicyInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const current = await this.loadPolicyRow(manager, policyId, associationId)

      if (!current) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }

      const product = await manager.findOne(CreditProduct, {
        where: { id: current.product_id, associationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!product) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }

      const nextCode = input.code ?? product.code
      if (nextCode !== product.code) {
        const duplicate = await manager.findOne(CreditProduct, {
          where: { associationId, code: nextCode },
        })
        if (duplicate) {
          throw new AppError(
            409,
            'CREDIT_PRODUCT_CODE_EXISTS',
            `Ya existe un producto de crédito con el código "${nextCode}".`,
          )
        }
      }

      product.code = nextCode
      product.name = input.name ?? product.name
      product.description =
        input.description !== undefined ? input.description : product.description
      product.active = input.active ?? product.active
      await manager.save(product)

      let effectiveFrom = input.effectiveFrom ?? todayIso()
      if (effectiveFrom <= dateOnly(current.effective_from)) {
        effectiveFrom = addDaysIso(dateOnly(current.effective_from), 1)
      }

      const maxRows = await manager.query<Array<{ version: number }>>(
        'SELECT COALESCE(MAX(version), 0) AS version FROM credit.credit_policy_versions WHERE product_id = $1',
        [product.id],
      )
      const nextVersion = Number(maxRows[0]?.version ?? 0) + 1

      await manager.query(
        `UPDATE credit.credit_policy_versions
            SET effective_to = $1
          WHERE product_id = $2
            AND effective_to IS NULL
            AND effective_from < $3`,
        [addDaysIso(effectiveFrom, -1), product.id, effectiveFrom],
      )

      const merged = this.mergedPolicyFields(current, input)
      const newPolicyId = await this.insertPolicyVersion(manager, {
        productId: product.id,
        version: nextVersion,
        effectiveFrom,
        effectiveTo: null,
        fields: merged,
        createdBy: context.actorUserId,
      })

      return { policyId: newPolicyId, previousPolicyId: current.id }
    })

    const policy = await this.getPolicy(associationId, result.policyId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.policy_version_created',
      entitySchema: 'credit',
      entityTable: 'credit_policy_versions',
      entityId: result.policyId,
      before: { policyVersionId: result.previousPolicyId },
      after: policySnapshot(policy),
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return { policy: policyDto(policy) }
  }

  async setPolicyStatus(
    associationId: string,
    policyId: string,
    input: PolicyStatusInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      const policy = await this.loadPolicyRow(manager, policyId, associationId)
      if (!policy) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }

      const product = await manager.findOne(CreditProduct, {
        where: { id: policy.product_id, associationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!product) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }

      const previous = product.active
      product.active = input.active
      await manager.save(product)

      return { productId: product.id, policyId, previous, active: product.active }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.policy_status_changed',
      entitySchema: 'credit',
      entityTable: 'credit_products',
      entityId: result.productId,
      before: { active: result.previous },
      after: { active: result.active, policyVersionId: result.policyId },
      reason: input.reason ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return { productId: result.productId, policyId: result.policyId, active: result.active }
  }

  /** Configuración de crédito derivada del plan y la política vigente. */
  async getSettings(associationId: string) {
    const planRows = await AppDataSource.query<
      Array<{
        id: string
        code: string
        amount: string
        due_day: number
        effective_from: string
      }>
    >(
      `SELECT id, code, amount::text AS amount, due_day, effective_from
         FROM savings.contribution_plans
        WHERE association_id = $1 AND status = 'active'
        ORDER BY effective_from DESC
        LIMIT 1`,
      [associationId],
    )

    const policies = await this.listPolicies(associationId)
    const current = policies.find((policy) => policy.active) ?? policies[0] ?? null

    return {
      cutoverDate: todayIso(),
      minimumMonthlyContribution: planRows[0] ? money(planRows[0].amount) : null,
      contributionPlan: planRows[0]
        ? {
            id: planRows[0].id,
            code: planRows[0].code,
            amount: money(planRows[0].amount),
            dueDay: Number(planRows[0].due_day),
            effectiveFrom: dateOnly(planRows[0].effective_from),
          }
        : null,
      contributionLookbackMonths: current?.policy.contributionLookbackMonths ?? 12,
      minimumContributionMonths: current?.policy.minContributionMonths ?? 6,
      minimumMembershipMonths: current?.policy.minMembershipMonths ?? 6,
      activePolicyId: current?.policy.id ?? null,
      activePolicyCode: current?.code ?? null,
    }
  }

  // ---------------------------- Elegibilidad ------------------------------

  async evaluateEligibility(
    associationId: string,
    input: EvaluateEligibilityInput,
    context: AuditContext,
  ): Promise<EligibilityResult> {
    const result = await AppDataSource.transaction(async (manager) => {
      const evaluation = await this.evaluateEligibilityInManager(manager, associationId, {
        memberId: input.memberId,
        policyVersionId: input.policyId,
        cutoffDate: input.cutoffDate,
        termMonths: input.termMonths,
        amount: input.amount,
        monthlyIncome: input.monthlyIncome,
        monthlyExpenses: input.monthlyExpenses,
        monthlyDebts: input.monthlyDebts,
        applicationId: null,
        actorUserId: context.actorUserId,
      })

      return evaluation
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.eligibility_evaluated',
      entitySchema: 'credit',
      entityTable: 'eligibility_evaluations',
      entityId: result.evaluationId,
      after: {
        memberId: result.member.id,
        policyVersionId: result.policy.id,
        eligible: result.eligible,
        finalMaximum: result.limits.finalMaximum,
        reasons: result.reasons.map((item) => item.code),
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return result
  }

  async evaluateEligibilityInManager(
    manager: EntityManager,
    associationId: string,
    input: {
      memberId: string
      policyVersionId: string
      cutoffDate?: string
      termMonths?: number
      amount?: string
      monthlyIncome?: string
      monthlyExpenses?: string
      monthlyDebts?: string
      applicationId: string | null
      actorUserId: string | null
    },
  ): Promise<EligibilityResult> {
    const member = await this.loadMember(manager, associationId, input.memberId)
    const policy = await this.loadPolicyRow(manager, input.policyVersionId, associationId)

    if (!policy) {
      throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
    }

    const cutoffDate = input.cutoffDate ?? todayIso()

    if (!isPolicyEffective(policy, cutoffDate)) {
      throw new AppError(
        409,
        'CREDIT_POLICY_NOT_EFFECTIVE',
        `La política "${policy.product_code}" no está vigente para la fecha ${cutoffDate}.`,
      )
    }

    const membershipMonths = fullMonthsBetween(dateOnly(member.joined_on), cutoffDate)
    const savingsBalance = await memberSavingsBalance(manager, member.id)
    const savingsCents = moneyToCents(savingsBalance)
    const lookbackStartPeriod = addMonthsIso(
      `${cutoffDate.slice(0, 7)}-01`,
      -(Math.max(policy.contribution_lookback_months, 1) - 1),
    ).slice(0, 7)

    const dueRows = await manager.query<
      Array<{ paid_periods: string; pending_periods: string }>
    >(
      `SELECT COUNT(*) FILTER (WHERE due.status = 'paid' AND due.period_key >= $2)::text AS paid_periods,
              COUNT(*) FILTER (
                WHERE due.status IN ('pending', 'partial', 'overdue')
              )::text AS pending_periods
         FROM savings.contribution_dues due
        WHERE due.member_id = $1`,
      [member.id, lookbackStartPeriod],
    )

    const paidContributionPeriods = Number(dueRows[0]?.paid_periods ?? 0)
    const pendingPeriods = Number(dueRows[0]?.pending_periods ?? 0)

    const missRows = await manager.query<Array<{ counted: string }>>(
      `SELECT COUNT(*)::text AS counted
         FROM savings.contribution_miss_events event
        WHERE event.member_id = $1
          AND event.is_counted = true
          AND event.counted_on >= $2`,
      [member.id, addMonthsIso(cutoffDate, -policy.contribution_lookback_months)],
    )
    const countedMisses = Number(missRows[0]?.counted ?? 0)

    const loanRows = await manager.query<
      Array<{
        active_loans: string
        total_loans: string
        overdue_loans: string
        settled_loans: string
      }>
    >(
      `SELECT COUNT(*) FILTER (WHERE status IN ('active', 'overdue'))::text AS active_loans,
              COUNT(*)::text AS total_loans,
              COUNT(*) FILTER (WHERE status = 'overdue')::text AS overdue_loans,
              COUNT(*) FILTER (WHERE status = 'settled')::text AS settled_loans
         FROM credit.loans
        WHERE member_id = $1`,
      [member.id],
    )

    const activeLoans = Number(loanRows[0]?.active_loans ?? 0)
    const totalLoans = Number(loanRows[0]?.total_loans ?? 0)
    const overdueLoans = Number(loanRows[0]?.overdue_loans ?? 0)
    const settledLoans = Number(loanRows[0]?.settled_loans ?? 0)

    const overdueAccrualRows = await manager.query<Array<{ overdue: boolean }>>(
      `SELECT EXISTS(
         SELECT 1
           FROM credit.interest_accruals accrual
           INNER JOIN credit.loans loan ON loan.id = accrual.loan_id
          WHERE loan.member_id = $1
            AND accrual.due_on < $2::date
            AND accrual.status IN ('pending', 'partial', 'overdue')
            AND accrual.paid_amount < accrual.accrued_amount
       ) AS overdue`,
      [member.id, cutoffDate],
    )
    const hasOverdueAccruals = overdueAccrualRows[0]?.overdue === true

    const creditHistory =
      overdueLoans > 0 || hasOverdueAccruals
        ? 'late'
        : totalLoans === 0
          ? 'none'
          : 'good'

    const termMonths = input.termMonths ?? policy.max_term_months
    const periods = Math.max(
      Math.floor(termMonths / Math.max(policy.payment_frequency_months, 1)),
      1,
    )
    const creditConfiguration = await configurationService.getOrCreate(manager, associationId)
    const configuredCreditRate = Number(creditConfiguration.tasaInteresCreditoMensual)
    const useConfiguredRate =
      Number.isFinite(configuredCreditRate) && configuredCreditRate >= 0 && configuredCreditRate <= 100
    const periodicRate = periodicRateFor({
      interestRatePercent: useConfiguredRate
        ? configuredCreditRate.toFixed(2)
        : policy.interest_rate_percent,
      ratePeriod: useConfiguredRate ? 'monthly' : policy.interest_rate_period,
      paymentFrequencyMonths: policy.payment_frequency_months,
    })

    const incomeCents = input.monthlyIncome ? moneyToCents(input.monthlyIncome) : null
    const expensesCents = input.monthlyExpenses ? moneyToCents(input.monthlyExpenses) : 0
    const debtsCents = input.monthlyDebts ? moneyToCents(input.monthlyDebts) : 0

    const netCents =
      incomeCents === null ? null : Math.max(incomeCents - expensesCents - debtsCents, 0)
    const capacityCents =
      netCents === null
        ? null
        : Math.round(netCents * Number(policy.payment_capacity_ratio))

    const maxBySavings = policy.limit_by_savings
      ? Math.round(
          savingsCents * Number(policy.savings_multiplier ?? '0'),
        )
      : null
    const maxByCapacity =
      policy.limit_by_payment_capacity && capacityCents !== null
        ? principalFromPaymentCapacity({
            capacityCents,
            periodicRate,
            periods,
          })
        : null

    const historyFactor =
      creditHistory === 'none'
        ? Number(policy.first_credit_limit_ratio)
        : creditHistory === 'late'
          ? Number(policy.late_history_limit_ratio)
          : 1
    const policyMaximumCents =
      policy.max_amount === null ? null : moneyToCents(policy.max_amount)
    const maxByHistory =
      policy.limit_by_history && policyMaximumCents !== null
        ? Math.round(policyMaximumCents * historyFactor)
        : null

    let finalMaximumCents: number | null = policyMaximumCents
    for (const limit of [maxBySavings, maxByCapacity, maxByHistory]) {
      if (limit !== null) {
        finalMaximumCents = finalMaximumCents === null ? limit : Math.min(finalMaximumCents, limit)
      }
    }
    if (finalMaximumCents === null) {
      // Política sin tope máximo ni límites adicionales: el monto solicitado
      // (o el mínimo de la política) marca la referencia de elegibilidad.
      finalMaximumCents = Math.max(
        input.amount ? moneyToCents(input.amount) : 0,
        moneyToCents(policy.min_amount),
      )
    }
    finalMaximumCents = Math.max(finalMaximumCents, 0)

    const reasons: EligibilityReason[] = []

    if (!ALLOWED_MEMBER_STATUSES.has(member.status)) {
      reasons.push(
        reason(
          'MEMBERSHIP_NOT_ACTIVE',
          `El socio no está activo (estado actual: ${member.status}).`,
          'memberId',
        ),
      )
    }

    if (membershipMonths < policy.min_membership_months) {
      reasons.push(
        reason(
          'MEMBERSHIP_BELOW_MINIMUM',
          `Antigüedad insuficiente: ${membershipMonths} de ${policy.min_membership_months} meses requeridos.`,
          'membershipMonths',
        ),
      )
    }

    if (paidContributionPeriods < policy.min_contribution_months) {
      reasons.push(
        reason(
          'CONTRIBUTION_PERIODS_BELOW_MINIMUM',
          `Aportaciones completas insuficientes: ${paidContributionPeriods} de ${policy.min_contribution_months} períodos requeridos en los últimos ${policy.contribution_lookback_months} meses.`,
          'paidContributionPeriods',
        ),
      )
    }

    if (pendingPeriods > policy.max_pending_contribution_periods) {
      reasons.push(
        reason(
          'PENDING_PERIODS_EXCEEDED',
          `Tiene ${pendingPeriods} período(s) de aportación pendientes; el máximo es ${policy.max_pending_contribution_periods}.`,
          'pendingPeriods',
        ),
      )
    }

    if (countedMisses > policy.max_missed_contribution_periods) {
      reasons.push(
        reason(
          'MISSED_PERIODS_EXCEEDED',
          `Tiene ${countedMisses} falta(s) contabilizada(s); el máximo es ${policy.max_missed_contribution_periods}.`,
          'countedMisses',
        ),
      )
    }

    if (activeLoans >= policy.max_active_loans) {
      reasons.push(
        reason(
          'ACTIVE_LOANS_LIMIT_REACHED',
          `Ya tiene ${activeLoans} préstamo(s) activo(s); el máximo es ${policy.max_active_loans}.`,
          'activeLoans',
        ),
      )
    }

    if (policy.block_if_loan_overdue && creditHistory === 'late') {
      reasons.push(
        reason(
          'LOAN_OVERDUE',
          'El socio registra mora en un préstamo o devengo vencido.',
          'creditHistory',
        ),
      )
    }

    if (policy.limit_by_savings && savingsCents <= 0) {
      reasons.push(
        reason(
          'NO_SAVINGS_BALANCE',
          'No registra saldo disponible en certificados, ahorro ordinario o fondo voluntario para respaldar el crédito.',
          'savingsBalance',
        ),
      )
    }

    if (policy.limit_by_payment_capacity && capacityCents === null) {
      reasons.push(
        reason(
          'PAYMENT_CAPACITY_REQUIRED',
          'La política exige ingresos, egresos y deudas mensuales para calcular la capacidad de pago.',
          'monthlyIncome',
        ),
      )
    }

    if (finalMaximumCents < moneyToCents(policy.min_amount)) {
      reasons.push(
        reason(
          'LIMIT_BELOW_MINIMUM',
          `El límite elegible (${centsToMoney(finalMaximumCents)}) es inferior al monto mínimo de la política (${money(policy.min_amount)}).`,
          'finalMaximum',
        ),
      )
    }

    if (finalMaximumCents <= 0) {
      reasons.push(
        reason('NO_ELIGIBLE_LIMIT', 'No hay un límite de crédito disponible.', 'finalMaximum'),
      )
    }

    if (input.amount && moneyToCents(input.amount) > finalMaximumCents) {
      reasons.push(
        reason(
          'AMOUNT_EXCEEDS_ELIGIBLE_LIMIT',
          `El monto solicitado (${money(input.amount)}) supera el límite elegible (${centsToMoney(finalMaximumCents)}).`,
          'amount',
        ),
      )
    }

    const eligible = reasons.length === 0

    const inputsSnapshot = {
      cutoffDate,
      membershipMonths,
      savingsBalance: centsToMoney(savingsCents),
      lookbackStartPeriod,
      paidContributionPeriods,
      pendingPeriods,
      countedMisses,
      activeLoans,
      totalLoans,
      overdueLoans,
      settledLoans,
      creditHistory,
      termMonths,
      periods,
      periodicRate,
      monthlyIncome: input.monthlyIncome ?? null,
      monthlyExpenses: input.monthlyExpenses ?? null,
      monthlyDebts: input.monthlyDebts ?? null,
      monthlyNetCapacity: netCents === null ? null : centsToMoney(netCents),
      requestedAmount: input.amount ?? null,
      policy: policySnapshot(policy),
    }

    const evaluation = await manager.save(
      manager.create(EligibilityEvaluation, {
        memberId: member.id,
        applicationId: input.applicationId,
        policyVersionId: policy.id,
        evaluatedBy: input.actorUserId,
        evaluatedAt: new Date(),
        cutoffOn: cutoffDate,
        eligible,
        membershipMonths,
        paidContributionPeriods,
        pendingPeriods,
        countedMisses,
        activeLoans,
        creditHistory,
        monthlyNetCapacity: netCents === null ? null : centsToMoney(netCents),
        maxBySavings: maxBySavings === null ? null : centsToMoney(maxBySavings),
        maxByCapacity: maxByCapacity === null ? null : centsToMoney(maxByCapacity),
        maxByHistory: maxByHistory === null ? null : centsToMoney(maxByHistory),
        finalMaximum: centsToMoney(finalMaximumCents),
        reasons,
        inputsSnapshot,
      }),
    )

    return {
      evaluationId: evaluation.id,
      eligible,
      cutoffDate,
      member: {
        id: member.id,
        memberCode: member.member_code,
        name: fullName(member),
        status: member.status,
        joinedOn: dateOnly(member.joined_on),
      },
      policy: policyDto(policy),
      metrics: {
        membershipMonths,
        paidContributionPeriods,
        pendingPeriods,
        countedMisses,
        activeLoans,
        totalLoans,
        overdueLoans,
        creditHistory,
        savingsBalance: centsToMoney(savingsCents),
        monthlyIncome: input.monthlyIncome ?? null,
        monthlyExpenses: input.monthlyExpenses ?? null,
        monthlyDebts: input.monthlyDebts ?? null,
        monthlyNetCapacity: netCents === null ? null : centsToMoney(netCents),
        termMonths,
        periods,
      },
      limits: {
        policyMaximum: policy.max_amount === null ? null : money(policy.max_amount),
        bySavings: maxBySavings === null ? null : centsToMoney(maxBySavings),
        byCapacity: maxByCapacity === null ? null : centsToMoney(maxByCapacity),
        byHistory: maxByHistory === null ? null : centsToMoney(maxByHistory),
        finalMaximum: centsToMoney(finalMaximumCents),
      },
      requestedAmount: input.amount ? money(input.amount) : null,
      reasons,
    }
  }

  // ----------------------------- Solicitudes ------------------------------

  async listApplications(
    associationId: string,
    query: ListApplicationsQuery,
    access: { memberId: string | null; canSeeAll: boolean },
  ) {
    if (!access.canSeeAll && !access.memberId) {
      throw new AppError(403, 'FORBIDDEN', 'El usuario no tiene un socio vinculado.')
    }

    if (!access.canSeeAll && query.memberId && query.memberId !== access.memberId) {
      throw new AppError(403, 'FORBIDDEN', 'No puedes consultar solicitudes de otro socio.')
    }

    const params: unknown[] = [associationId]
    const clauses = ['member.association_id = $1']

    const memberFilter = access.canSeeAll ? query.memberId : access.memberId
    if (memberFilter) {
      params.push(memberFilter)
      clauses.push(`application.member_id = $${params.length}`)
    }

    if (query.status) {
      params.push(query.status)
      clauses.push(`application.status = $${params.length}`)
    }

    const where = clauses.join(' AND ')

    const countRows = await AppDataSource.query<Array<{ total: string }>>(
      `SELECT COUNT(*)::text AS total
         FROM credit.loan_applications application
         INNER JOIN core.members member ON member.id = application.member_id
        WHERE ${where}`,
      params,
    )
    const total = Number(countRows[0]?.total ?? 0)

    const rows = await AppDataSource.query<ApplicationRow[]>(
      `SELECT application.*,
              member.member_code,
              person.given_names,
              person.family_names,
              member.status AS member_status,
              product.id AS product_id,
              product.code AS product_code,
              product.name AS product_name
         FROM credit.loan_applications application
         INNER JOIN core.members member ON member.id = application.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN credit.credit_policy_versions policy ON policy.id = application.policy_version_id
         INNER JOIN credit.credit_products product ON product.id = policy.product_id
        WHERE ${where}
        ORDER BY application.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.limit, (query.page - 1) * query.limit],
    )

    return {
      data: rows.map((row) => this.applicationListItem(row)),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    }
  }

  async getApplication(associationId: string, applicationId: string) {
    const row = await this.loadApplicationRow(AppDataSource.manager, associationId, applicationId)

    if (!row) {
      throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
    }

    const [
      evaluations,
      recommendations,
      decisions,
      events,
      documentRequests,
      documents,
      memberPhone,
      loans,
    ] = await Promise.all([
        AppDataSource.query<
          Array<{
            id: string
            cutoff_on: string
            eligible: boolean
            final_maximum: string | null
            credit_history: string
            reasons: unknown
            evaluated_at: Date | string
          }>
        >(
          `SELECT id, cutoff_on, eligible, final_maximum::text AS final_maximum,
                  credit_history, reasons, evaluated_at
             FROM credit.eligibility_evaluations
            WHERE application_id = $1
            ORDER BY evaluated_at DESC`,
          [applicationId],
        ),
        AppDataSource.query<
          Array<{
            id: string
            recommendation: string
            recommended_amount: string | null
            reason: string
            recommended_at: Date | string
          }>
        >(
          `SELECT id, recommendation, recommended_amount::text AS recommended_amount,
                  reason, recommended_at
             FROM credit.application_recommendations
            WHERE application_id = $1
            ORDER BY recommended_at DESC`,
          [applicationId],
        ),
        AppDataSource.query<
          Array<{
            id: string
            decision: string
            stage: string
            actor_role: string | null
            amount_approved: string | null
            reason: string
            decided_at: Date | string
            actor_name: string | null
          }>
        >(
          `SELECT decision.id, decision.decision, decision.stage, decision.actor_role,
                  decision.amount_approved::text AS amount_approved, decision.reason,
                  decision.decided_at,
                  NULLIF(TRIM(CONCAT(person.given_names, ' ', person.family_names)), '') AS actor_name
             FROM credit.application_decisions decision
             LEFT JOIN auth.users actor ON actor.id = decision.decided_by
             LEFT JOIN core.persons person ON person.id = actor.person_id
            WHERE decision.application_id = $1
            ORDER BY decision.decided_at DESC`,
          [applicationId],
        ),
        AppDataSource.query<
          Array<{
            id: string
            from_status: string | null
            to_status: string
            action: string
            actor_role: string | null
            public_note: string | null
            occurred_at: Date | string
            actor_name: string | null
          }>
        >(
          `SELECT event.id, event.from_status, event.to_status, event.action, event.actor_role,
                  event.public_note, event.occurred_at,
                  NULLIF(TRIM(CONCAT(person.given_names, ' ', person.family_names)), '') AS actor_name
             FROM credit.application_status_events event
             LEFT JOIN auth.users actor ON actor.id = event.actor_user_id
             LEFT JOIN core.persons person ON person.id = actor.person_id
            WHERE event.application_id = $1
            ORDER BY event.occurred_at ASC`,
          [applicationId],
        ),
        AppDataSource.query<
          Array<{
            id: string
            document_type: string
            note: string | null
            status: string
            requested_at: Date | string
            fulfilled_at: Date | string | null
          }>
        >(
          `SELECT id, document_type, note, status, requested_at, fulfilled_at
             FROM credit.application_document_requests
            WHERE application_id = $1
            ORDER BY requested_at ASC`,
          [applicationId],
        ),
        AppDataSource.query<
          Array<{
            id: string
            file_id: string | null
            document_type: string
            review_status: string
            reviewed_at: Date | string | null
            reference: string | null
            notes: string | null
            registered_by: string | null
            registered_at: Date | string | null
            file_name: string | null
            content_type: string | null
            registered_by_name: string | null
          }>
        >(
          `SELECT document.id,
                  document.file_id,
                  document.document_type,
                  document.review_status,
                  document.reviewed_at,
                  document.reference,
                  document.notes,
                  document.registered_by,
                  document.registered_at,
                  file.original_filename AS file_name,
                  file.content_type,
                  NULLIF(TRIM(CONCAT(registrar_person.given_names, ' ', registrar_person.family_names)), '') AS registered_by_name
             FROM credit.application_documents document
             LEFT JOIN documents.files file ON file.id = document.file_id AND file.deleted_at IS NULL
             LEFT JOIN auth.users registrar ON registrar.id = document.registered_by
             LEFT JOIN core.persons registrar_person ON registrar_person.id = registrar.person_id
            WHERE document.application_id = $1
            ORDER BY document.registered_at ASC, document.id ASC`,
          [applicationId],
        ),
        this.loadMemberPhone(AppDataSource.manager, row.member_id),
        AppDataSource.query<
          Array<{
            id: string
            loan_number: string
            status: string
            modalidad_pago: string
            tasa_interes_aplicada: string
            disbursed_on: Date | string | null
            maturity_on: Date | string | null
            amortization_method: string
            principal_original: string
            principal_outstanding: string
            interest_outstanding: string
          }>
        >(
          `SELECT loan.id, loan.loan_number, loan.status, loan.modalidad_pago,
                  loan.tasa_interes_aplicada::text AS tasa_interes_aplicada,
                  loan.disbursed_on, loan.maturity_on, loan.amortization_method,
                  loan.principal_original::text AS principal_original,
                  loan.principal_outstanding::text AS principal_outstanding,
                  loan.interest_outstanding::text AS interest_outstanding
             FROM credit.loans loan
            WHERE loan.application_id = $1
            LIMIT 1`,
          [applicationId],
        ),
      ])

    const [viabilityMember, tasaInteresVigente, memberIdentityNumber] = await Promise.all([
      this.loadMember(AppDataSource.manager, associationId, row.member_id),
      this.getConfiguredInterestRate(AppDataSource.manager, associationId),
      this.loadMemberIdentityNumber(AppDataSource.manager, row.member_id),
    ])
    const [viability, solvencia] = await Promise.all([
      this.computeMemberViability(AppDataSource.manager, viabilityMember),
      this.computeMemberSolvency(AppDataSource.manager, associationId, viabilityMember),
    ])

    const mappedDocuments = documents.map((item) => ({
      id: item.id,
      fileId: item.file_id,
      documentType: item.document_type,
      reviewStatus: item.review_status,
      reviewedAt: isoDateTime(item.reviewed_at),
      reference: item.reference,
      notes: item.notes,
      registeredBy: item.registered_by,
      registeredByName: item.registered_by_name,
      registeredAt: isoDateTime(item.registered_at),
      fileName: item.file_name,
      contentType: item.content_type,
    }))
    const signedDocuments = {
      resolucion_firmada: null,
      pagare_firmado: null,
      acta_firmada: null,
    } as Record<(typeof CREDIT_SIGNED_DOCUMENT_TYPES)[number], (typeof mappedDocuments)[number] | null>
    for (const document of mappedDocuments) {
      if (
        document.fileId &&
        (CREDIT_SIGNED_DOCUMENT_TYPES as readonly string[]).includes(document.documentType)
      ) {
        signedDocuments[
          document.documentType as (typeof CREDIT_SIGNED_DOCUMENT_TYPES)[number]
        ] = document
      }
    }
    const signedDocumentTypes: readonly string[] = [
      ...CREDIT_SIGNED_DOCUMENT_TYPES,
      SIGNED_DOCUMENT_TYPE,
    ]
    const signedDocument =
      [...mappedDocuments]
        .reverse()
        .find(
          (document) =>
            document.fileId && signedDocumentTypes.includes(document.documentType),
        ) ?? null
    const hasLegacySignedDocument = mappedDocuments.some(
      (document) => document.fileId && document.documentType === SIGNED_DOCUMENT_TYPE,
    )
    const hasAnyNewSignedDocument = CREDIT_SIGNED_DOCUMENT_TYPES.some((type) =>
      Boolean(signedDocuments[type]),
    )
    const signedDocumentsComplete =
      CREDIT_SIGNED_DOCUMENT_TYPES.every((type) => Boolean(signedDocuments[type])) ||
      (hasLegacySignedDocument && !hasAnyNewSignedDocument)

    const latestByType = new Map<string, (typeof mappedDocuments)[number]>()
    for (const document of mappedDocuments) {
      if ((CREDIT_CHECKLIST_TYPES as readonly string[]).includes(document.documentType)) {
        latestByType.set(document.documentType, document)
      }
    }
    const checklist = CREDIT_CHECKLIST_TYPES.map((type) => ({
      type,
      label: CREDIT_CHECKLIST_LABELS[type],
      complete: latestByType.has(type),
      document: latestByType.get(type) ?? null,
    }))

    const committeeSession = row.acta_numero
      ? (() => {
          const montoAprobado = money(row.recommended_amount ?? row.amount_requested)
          const gastosAdministrativos = money(row.credito_gastos_administrativos ?? '0')
          const desgravamen = money(row.credito_desgravamen ?? '0')
          const totalLiquidar = centsToMoney(
            Math.max(
              moneyToCents(montoAprobado) -
                moneyToCents(gastosAdministrativos) -
                moneyToCents(desgravamen),
              0,
            ),
          )
          return {
            numeroActa: row.acta_numero,
            ciudad: row.acta_ciudad ?? '',
            fechaReunion: row.acta_fecha_reunion ? dateOnly(row.acta_fecha_reunion) : null,
            horaInicio: row.acta_hora_inicio ?? '',
            horaFin: row.acta_hora_fin ?? '',
            gastosAdministrativos,
            desgravamen,
            descripcionPrenda: row.descripcion_prenda ?? '',
            autoridades: normalizeCreditAuthorities(row.credito_autoridades),
            votacionComite: normalizeCommitteeVotes(row.votacion_comite),
            tasaInteresAplicada: loans[0]
              ? creditRate(loans[0].tasa_interes_aplicada)
              : null,
            montoAprobado,
            totalLiquidar,
            loanNumber: loans[0]?.loan_number ?? null,
          }
        })()
      : null

    return {
      ...this.applicationListItem(row),
      publicObservations: row.public_observations,
      privateObservations: row.private_observations,
      submittedAt: isoDateTime(row.submitted_at),
      updatedAt: isoDateTime(row.updated_at),
      evaluations: evaluations.map((item) => ({
        id: item.id,
        cutoffDate: dateOnly(item.cutoff_on),
        eligible: item.eligible,
        finalMaximum: amountValue(item.final_maximum),
        creditHistory: item.credit_history,
        reasons: item.reasons,
        evaluatedAt: isoDateTime(item.evaluated_at),
      })),
      recommendations: recommendations.map((item) => ({
        id: item.id,
        recommendation: item.recommendation,
        recommendedAmount: amountValue(item.recommended_amount),
        reason: item.reason,
        recommendedAt: isoDateTime(item.recommended_at),
      })),
      memberPhone: memberPhone ?? null,
      memberIdentityNumber: memberIdentityNumber ?? null,
      descripcionPrenda: row.descripcion_prenda ?? '',
      decisions: decisions.map((item) => ({
        id: item.id,
        decision: item.decision,
        stage: item.stage,
        actorRole: item.actor_role,
        actorName: item.actor_name,
        amountApproved: amountValue(item.amount_approved),
        reason: item.reason,
        decidedAt: isoDateTime(item.decided_at),
      })),
      events: events.map((item) => ({
        id: item.id,
        fromStatus: item.from_status,
        toStatus: item.to_status,
        action: item.action,
        actorRole: item.actor_role,
        actorName: item.actor_name,
        note: item.public_note,
        occurredAt: isoDateTime(item.occurred_at),
      })),
      loan: loans[0]
        ? {
            id: loans[0].id,
            loanNumber: loans[0].loan_number,
            status: loans[0].status,
            modalidadPago: loans[0].modalidad_pago,
            tasaInteresAplicada: creditRate(loans[0].tasa_interes_aplicada),
            disbursedOn: loans[0].disbursed_on ? dateOnly(loans[0].disbursed_on) : null,
            maturityOn: loans[0].maturity_on ? dateOnly(loans[0].maturity_on) : null,
            amortizationMethod: loans[0].amortization_method,
            principalOriginal: money(loans[0].principal_original),
            principalOutstanding: money(loans[0].principal_outstanding),
            interestOutstanding: money(loans[0].interest_outstanding),
            totalOutstanding: centsToMoney(
              moneyToCents(loans[0].principal_outstanding) +
                moneyToCents(loans[0].interest_outstanding),
            ),
          }
        : null,
      documentRequests: documentRequests.map((item) => ({
        id: item.id,
        documentType: item.document_type,
        note: item.note,
        status: item.status,
        requestedAt: isoDateTime(item.requested_at),
        fulfilledAt: isoDateTime(item.fulfilled_at),
      })),
      documents: mappedDocuments,
      signedDocument,
      signedDocumentUrl: signedDocument
        ? `/credit/applications/${applicationId}/signed-document`
        : null,
      signedDocuments,
      signedDocumentsComplete,
      committeeSession,
      checklist,
      checklistComplete: checklist.every((item) => item.complete),
      viability,
      solvencia,
      tasaInteresVigente,
    }
  }

  private async assertChecklistComplete(
    manager: EntityManager,
    applicationId: string,
  ): Promise<void> {
    const rows = await manager.query<Array<{ document_type: string }>>(
      `SELECT DISTINCT document_type
         FROM credit.application_documents
        WHERE application_id = $1
          AND document_type = ANY($2::varchar[])`,
      [applicationId, [...CREDIT_CHECKLIST_TYPES]],
    )
    const present = new Set(rows.map((row) => row.document_type))
    const missing = CREDIT_CHECKLIST_TYPES.filter((type) => !present.has(type))
    if (missing.length > 0) {
      throw new AppError(
        422,
        'CREDIT_CHECKLIST_INCOMPLETE',
        'Antes de presentar la solicitud debes registrar los tres documentos obligatorios.',
        missing.map((type) => ({
          field: `checklist.${type}`,
          message: `Falta: ${CREDIT_CHECKLIST_LABELS[type]}.`,
        })),
      )
    }
  }

  async registerApplicationDocument(
    associationId: string,
    applicationId: string,
    input: RegisterApplicationDocumentInput,
    context: AuditContext,
  ) {
    const storedFile = decodeUploadedDocument(
      input,
      `${associationId}/applications/${applicationId}`,
    )

    const result = await AppDataSource.transaction(async (manager) => {
      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)
      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      const blockedStatuses = new Set<CreditApplicationStatus>([
        CreditApplicationStatus.APROBADO_COMITE,
        CreditApplicationStatus.APROBADO_PRESIDENCIA,
        CreditApplicationStatus.DESEMBOLSADO,
        CreditApplicationStatus.APPROVED,
        CreditApplicationStatus.REJECTED,
        CreditApplicationStatus.CANCELLED,
        CreditApplicationStatus.CLOSED,
        CreditApplicationStatus.ACTIVE,
      ])
      if (blockedStatuses.has(row.status)) {
        throw new AppError(
          409,
          'APPLICATION_DOCUMENTS_LOCKED',
          `No se pueden registrar documentos en una solicitud en estado ${row.status}.`,
        )
      }

      const fileId = storedFile
        ? await persistUploadedFile(manager, {
            associationId,
            memberId: row.member_id,
            uploadedBy: context.actorUserId!,
            file: storedFile,
          })
        : null

      const document = await manager.save(
        manager.create(ApplicationDocument, {
          applicationId: row.id,
          fileId,
          documentType: input.documentType,
          reviewStatus: 'registered',
          reviewedBy: null,
          reviewedAt: null,
          reference: input.reference?.trim() || null,
          notes: input.notes?.trim() || null,
          registeredBy: context.actorUserId,
          registeredAt: new Date(),
        }),
      )

      return {
        documentId: document.id,
        memberId: row.member_id,
        documentType: input.documentType,
        fileId,
        hasFile: Boolean(fileId),
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.document_registered',
      entitySchema: 'credit',
      entityTable: 'application_documents',
      entityId: result.documentId,
      after: {
        applicationId,
        documentType: result.documentType,
        fileId: result.fileId,
        hasFile: result.hasFile,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return this.getApplication(associationId, applicationId)
  }

  /**
   * Sube el documento firmado (PDF o imagen) por el Comité de Crédito, el
   * Garante y el Responsable (Socio). Si la solicitud está en `pendiente_firma`
   * la envía automáticamente a `en_revision_gerencia`; si ya está en Gerencia
   * permite reemplazar el archivo sin cambiar el estado.
   */
  async uploadSignedDocument(
    associationId: string,
    applicationId: string,
    input: UploadSignedDocumentInput,
    context: AuditContext,
  ) {
    const storedFile = decodeUploadedDocument(
      input,
      `${associationId}/applications/${applicationId}/firmados`,
    )
    if (!storedFile) {
      throw new AppError(
        422,
        'SIGNED_DOCUMENT_REQUIRED',
        'Debes adjuntar el PDF o imagen firmada por el Comité, el Garante y el Responsable.',
      )
    }

    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)
      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      const allowedStatuses = new Set<CreditApplicationStatus>([
        CreditApplicationStatus.PENDIENTE_FIRMA,
        CreditApplicationStatus.EN_REVISION_GERENCIA,
      ])
      if (!allowedStatuses.has(row.status)) {
        throw new AppError(
          409,
          'SIGNED_DOCUMENT_NOT_ALLOWED',
          `Solo se puede subir el documento firmado cuando la solicitud está PENDIENTE_FIRMA o EN_REVISION_GERENCIA (estado actual: ${row.status}).`,
        )
      }

      const fileId = await persistUploadedFile(manager, {
        associationId,
        memberId: row.member_id,
        uploadedBy: context.actorUserId!,
        file: storedFile,
      })

      const documentType = input.documentType

      await manager.query(
        `UPDATE credit.application_documents
            SET review_status = 'superseded'
          WHERE application_id = $1
            AND document_type = $2
            AND review_status <> 'superseded'`,
        [applicationId, documentType],
      )

      const documentLabel = CREDIT_SIGNED_DOCUMENT_LABELS[documentType]
      const document = await manager.save(
        manager.create(ApplicationDocument, {
          applicationId: row.id,
          fileId,
          documentType,
          reviewStatus: 'registered',
          reviewedBy: null,
          reviewedAt: null,
          reference: null,
          notes: input.notes?.trim() || `${documentLabel} firmada por el Comité de Crédito.`,
          registeredBy: context.actorUserId,
          registeredAt: new Date(),
        }),
      )

      const signedRows = await manager.query<Array<{ document_type: string }>>(
        `SELECT DISTINCT document_type
           FROM credit.application_documents
          WHERE application_id = $1
            AND document_type = ANY($2::varchar[])
            AND file_id IS NOT NULL`,
        [applicationId, [...CREDIT_SIGNED_DOCUMENT_TYPES]],
      )
      const presentSigned = new Set(signedRows.map((item) => item.document_type))
      const signedDocumentsComplete = CREDIT_SIGNED_DOCUMENT_TYPES.every((type) =>
        presentSigned.has(type),
      )

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      const previous = application.status
      const nextStatus =
        previous === CreditApplicationStatus.PENDIENTE_FIRMA && signedDocumentsComplete
          ? CreditApplicationStatus.EN_REVISION_GERENCIA
          : previous
      if (nextStatus !== previous) {
        application.status = nextStatus
        await manager.save(application)
      }

      const transitioned = nextStatus !== previous
      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previous,
        toStatus: nextStatus,
        action: transitioned
          ? 'signed_documents_complete'
          : previous === CreditApplicationStatus.PENDIENTE_FIRMA
            ? 'signed_document_uploaded'
            : 'signed_document_replaced',
        actorUserId: context.actorUserId!,
        actorRole: actorRoleFromContext(context),
        publicNote: transitioned
          ? `${documentLabel} (${storedFile.fileName}) subida. Los 3 documentos firmados (Resolución, Pagaré y Acta) están completos; la solicitud pasa a Gerencia para su dictamen.`
          : previous === CreditApplicationStatus.PENDIENTE_FIRMA
            ? `${documentLabel} (${storedFile.fileName}) subida. Faltan documentos firmados para enviar a Gerencia.`
            : `${documentLabel} (${storedFile.fileName}) reemplazada en revisión de Gerencia.`,
      })

      return {
        applicationId: application.id,
        documentId: document.id,
        documentType,
        fileId,
        fileName: storedFile.fileName,
        memberId: row.member_id,
        applicationCode: application.applicationCode,
        previousStatus: previous,
        status: nextStatus,
        signedDocumentsComplete,
        transitioned,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.signed_document_uploaded',
      entitySchema: 'credit',
      entityTable: 'application_documents',
      entityId: result.documentId,
      after: {
        applicationId: result.applicationId,
        applicationCode: result.applicationCode,
        fileId: result.fileId,
        fileName: result.fileName,
        documentType: result.documentType,
        signedDocumentsComplete: result.signedDocumentsComplete,
        previousStatus: result.previousStatus,
        status: result.status,
        actorRole: actorRoleFromContext(context),
      },
      reason: `Subida de documento firmado (${CREDIT_SIGNED_DOCUMENT_LABELS[result.documentType]}).`,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    if (result.transitioned) {
      await notificationsService.createForMember({
        memberId: result.memberId,
        kind: 'credit',
        title: 'Solicitud de crédito enviada a Gerencia',
        message: `La solicitud ${result.applicationCode} ya cuenta con Resolución, Pagaré y Acta firmados, y fue enviada a Gerencia para su dictamen.`,
        relatedEntityType: 'loan_application',
        relatedEntityId: result.applicationId,
      })
    }

    return this.getApplication(associationId, applicationId)
  }

  /**
   * Sirve la cédula o planilla de luz más reciente adjunta a una solicitud.
   * Valida pertenencia a la asociación y confina la lectura al directorio de
   * almacenamiento de documentos de crédito (sin path traversal).
   */
  async getApplicationSupportDocumentFile(
    associationId: string,
    applicationId: string,
    documentType: 'cedula' | 'planilla_luz',
  ) {
    const label = documentType === 'cedula' ? 'cédula' : 'planilla de luz'
    const rows = await AppDataSource.query<
      Array<{
        object_key: string
        original_filename: string
        content_type: string
      }>
    >(
      `SELECT file.object_key,
              file.original_filename,
              file.content_type
         FROM credit.application_documents document
         INNER JOIN documents.files file
           ON file.id = document.file_id AND file.deleted_at IS NULL
         INNER JOIN credit.loan_applications application
           ON application.id = document.application_id
         INNER JOIN core.members member
           ON member.id = application.member_id
        WHERE document.application_id = $1
          AND member.association_id = $2
          AND document.document_type = $3
          AND document.file_id IS NOT NULL
        ORDER BY document.registered_at DESC, document.id DESC
        LIMIT 1`,
      [applicationId, associationId, documentType],
    )
    const row = rows[0]
    if (!row) {
      throw new AppError(
        404,
        'SUPPORT_DOCUMENT_NOT_FOUND',
        `La solicitud no tiene ${label} adjunta.`,
      )
    }

    const root = path.resolve(CREDIT_DOCUMENT_STORAGE_ROOT)
    const absolutePath = path.resolve(root, row.object_key)
    if (!absolutePath.startsWith(`${root}${path.sep}`) && absolutePath !== root) {
      throw new AppError(409, 'DOCUMENT_PATH_INVALID', 'La ruta del documento no es válida.')
    }

    try {
      const buffer = await fs.readFile(absolutePath)
      return {
        buffer,
        fileName: row.original_filename,
        contentType: row.content_type,
      }
    } catch {
      throw new AppError(
        404,
        'SUPPORT_DOCUMENT_FILE_NOT_FOUND',
        `El archivo físico de la ${label} no está disponible. Vuelve a cargarlo.`,
      )
    }
  }

  /**
   * Descarga el último documento firmado adjunto a la solicitud. Si se indica
   * `documentType`, devuelve ese documento específico (Resolución, Pagaré o
   * Acta); sin tipo devuelve el más reciente de cualquier tipo firmado.
   */
  async getSignedDocumentFile(
    associationId: string,
    applicationId: string,
    documentType: string | null = null,
  ) {
    const allowedTypes: readonly string[] = [
      ...CREDIT_SIGNED_DOCUMENT_TYPES,
      SIGNED_DOCUMENT_TYPE,
    ]
    const typeFilter =
      documentType && allowedTypes.includes(documentType) ? documentType : null
    const rows = await AppDataSource.query<
      Array<{
        object_key: string
        original_filename: string
        content_type: string
      }>
    >(
      `SELECT file.object_key,
              file.original_filename,
              file.content_type
         FROM credit.application_documents document
         INNER JOIN documents.files file
           ON file.id = document.file_id AND file.deleted_at IS NULL
         INNER JOIN credit.loan_applications application
           ON application.id = document.application_id
         INNER JOIN core.members member
           ON member.id = application.member_id
        WHERE document.application_id = $1
          AND member.association_id = $2
          AND document.document_type = ANY($3::varchar[])
          AND document.file_id IS NOT NULL
        ORDER BY document.registered_at DESC, document.id DESC
        LIMIT 1`,
      [
        applicationId,
        associationId,
        typeFilter ? [typeFilter] : [...allowedTypes],
      ],
    )
    const row = rows[0]
    if (!row) {
      throw new AppError(
        404,
        'SIGNED_DOCUMENT_NOT_FOUND',
        'La solicitud todavía no tiene un documento firmado adjunto.',
      )
    }

    const root = path.resolve(CREDIT_DOCUMENT_STORAGE_ROOT)
    const absolutePath = path.resolve(root, row.object_key)
    if (!absolutePath.startsWith(`${root}${path.sep}`) && absolutePath !== root) {
      throw new AppError(409, 'DOCUMENT_PATH_INVALID', 'La ruta del documento no es válida.')
    }

    try {
      const buffer = await fs.readFile(absolutePath)
      return {
        buffer,
        fileName: row.original_filename,
        contentType: row.content_type,
      }
    } catch {
      throw new AppError(
        404,
        'SIGNED_DOCUMENT_FILE_NOT_FOUND',
        'El archivo físico del documento firmado no está disponible. Vuelve a subirlo.',
      )
    }
  }

  // -----------------------------------------------------------------------
  // Flujo administrativo: Ventanilla → Comité/Mesa → Gerencia/Desembolso
  // -----------------------------------------------------------------------

  private async loadMemberIdentityNumber(
    manager: EntityManager,
    memberId: string,
  ): Promise<string | null> {
    const rows = await manager.query<Array<{ identity_ciphertext: Buffer | null }>>(
      `SELECT person.identity_ciphertext
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE member.id = $1`,
      [memberId],
    )
    const cipher = rows[0]?.identity_ciphertext
    if (!cipher) return null
    try {
      return decryptPii(Buffer.isBuffer(cipher) ? cipher : Buffer.from(cipher))
    } catch {
      return null
    }
  }

  private async saveApplicationFileDocument(
    manager: EntityManager,
    input: {
      associationId: string
      applicationId: string
      memberId: string
      uploadedBy: string
      documentType: string
      document: UploadedDocumentPayload
      notes: string
    },
  ): Promise<string> {
    const stored = decodeUploadedDocument(
      input.document,
      `${input.associationId}/applications/${input.applicationId}`,
    )
    if (!stored) {
      throw new AppError(
        422,
        'DOCUMENT_REQUIRED',
        `El documento obligatorio ${input.documentType} no adjunta un archivo válido.`,
      )
    }
    const fileId = await persistUploadedFile(manager, {
      associationId: input.associationId,
      memberId: input.memberId,
      uploadedBy: input.uploadedBy,
      file: stored,
    })
    const document = await manager.save(
      manager.create(ApplicationDocument, {
        applicationId: input.applicationId,
        fileId,
        documentType: input.documentType,
        reviewStatus: 'registered',
        reviewedBy: null,
        reviewedAt: null,
        reference: null,
        notes: input.notes,
        registeredBy: input.uploadedBy,
        registeredAt: new Date(),
      }),
    )
    return document.id
  }

  private async loadMemberPhone(
    manager: EntityManager,
    memberId: string,
  ): Promise<string | null> {
    const rows = await manager.query<Array<{ value_ciphertext: Buffer | null }>>(
      `SELECT contact.value_ciphertext
         FROM core.members member
         INNER JOIN core.person_contacts contact ON contact.person_id = member.person_id
        WHERE member.id = $1
          AND contact.kind IN ('phone', 'mobile')
        ORDER BY contact.is_primary DESC, contact.created_at ASC
        LIMIT 1`,
      [memberId],
    )
    const cipher = rows[0]?.value_ciphertext
    if (!cipher) return null
    try {
      return decryptPii(Buffer.isBuffer(cipher) ? cipher : Buffer.from(cipher))
    } catch {
      return null
    }
  }

  private async loadLatestPolicyForProduct(
    manager: EntityManager,
    productId: string,
    associationId: string,
  ): Promise<PolicyRow | null> {
    const rows = await manager.query<PolicyRow[]>(
      `SELECT version.*,
              product.code AS product_code,
              product.name AS product_name,
              product.description AS product_description,
              product.active AS product_active
         FROM credit.credit_policy_versions version
         INNER JOIN credit.credit_products product ON product.id = version.product_id
        WHERE version.product_id = $1 AND product.association_id = $2
        ORDER BY (
          version.effective_from <= CURRENT_DATE
          AND (version.effective_to IS NULL OR version.effective_to >= CURRENT_DATE)
        ) DESC, version.version DESC
        LIMIT 1`,
      [productId, associationId],
    )
    return rows[0] ?? null
  }

  private async decisionsForApplications(applicationIds: string[]) {
    const map = new Map<
      string,
      Array<{
        id: string
        applicationId: string
        decision: string
        stage: string
        actorRole: string | null
        actorName: string | null
        amountApproved: string | null
        reason: string
        decidedAt: string | null
      }>
    >()
    if (applicationIds.length === 0) return map

    const rows = await AppDataSource.query<
      Array<{
        id: string
        application_id: string
        decision: string
        stage: string
        actor_role: string | null
        actor_name: string | null
        amount_approved: string | null
        reason: string
        decided_at: Date | string
      }>
    >(
      `SELECT decision.id, decision.application_id, decision.decision, decision.stage,
              decision.actor_role, decision.amount_approved::text AS amount_approved,
              decision.reason, decision.decided_at,
              NULLIF(TRIM(CONCAT(person.given_names, ' ', person.family_names)), '') AS actor_name
         FROM credit.application_decisions decision
         LEFT JOIN auth.users actor ON actor.id = decision.decided_by
         LEFT JOIN core.persons person ON person.id = actor.person_id
        WHERE decision.application_id = ANY($1::uuid[])
        ORDER BY decision.decided_at DESC`,
      [applicationIds],
    )

    for (const row of rows) {
      const list = map.get(row.application_id) ?? []
      list.push({
        id: row.id,
        applicationId: row.application_id,
        decision: row.decision,
        stage: row.stage,
        actorRole: row.actor_role,
        actorName: row.actor_name,
        amountApproved: row.amount_approved === null ? null : money(row.amount_approved),
        reason: row.reason,
        decidedAt: isoDateTime(row.decided_at),
      })
      map.set(row.application_id, list)
    }

    return map
  }

  /**
   * Documentos de checklist (cédula, planilla de luz y solicitud) por
   * solicitud, para que las bandejas de lista incluyan los metadatos de los
   * archivos y no solo el detalle individual.
   */
  private async applicationDocumentsForApplications(applicationIds: string[]) {
    const map = new Map<
      string,
      Array<{
        id: string
        fileId: string | null
        documentType: string
        reviewStatus: string
        reviewedAt: string | null
        reference: string | null
        notes: string | null
        registeredBy: string | null
        registeredByName: string | null
        registeredAt: string | null
        fileName: string | null
        contentType: string | null
      }>
    >()
    if (applicationIds.length === 0) return map

    const rows = await AppDataSource.query<
      Array<{
        id: string
        application_id: string
        file_id: string | null
        document_type: string
        review_status: string
        reviewed_at: Date | string | null
        reference: string | null
        notes: string | null
        registered_by: string | null
        registered_by_name: string | null
        registered_at: Date | string | null
        file_name: string | null
        content_type: string | null
      }>
    >(
      `SELECT document.id,
              document.application_id,
              document.file_id,
              document.document_type,
              document.review_status,
              document.reviewed_at,
              document.reference,
              document.notes,
              document.registered_by,
              NULLIF(TRIM(CONCAT(person.given_names, ' ', person.family_names)), '') AS registered_by_name,
              document.registered_at,
              file.original_filename AS file_name,
              file.content_type
         FROM credit.application_documents document
         LEFT JOIN documents.files file
           ON file.id = document.file_id AND file.deleted_at IS NULL
         LEFT JOIN auth.users registrar ON registrar.id = document.registered_by
         LEFT JOIN core.persons person ON person.id = registrar.person_id
        WHERE document.application_id = ANY($1::uuid[])
          AND document.document_type = ANY($2::varchar[])
        ORDER BY document.registered_at ASC, document.id ASC`,
      [applicationIds, [...CREDIT_CHECKLIST_TYPES]],
    )

    for (const row of rows) {
      const list = map.get(row.application_id) ?? []
      list.push({
        id: row.id,
        fileId: row.file_id,
        documentType: row.document_type,
        reviewStatus: row.review_status,
        reviewedAt: isoDateTime(row.reviewed_at),
        reference: row.reference,
        notes: row.notes,
        registeredBy: row.registered_by,
        registeredByName: row.registered_by_name,
        registeredAt: isoDateTime(row.registered_at),
        fileName: row.file_name,
        contentType: row.content_type,
      })
      map.set(row.application_id, list)
    }

    return map
  }

  private async signedDocumentsForApplications(applicationIds: string[]) {
    const map = new Map<
      string,
      {
        id: string
        fileId: string
        documentType: string
        reviewStatus: string
        reviewedAt: string | null
        reference: string | null
        notes: string | null
        registeredBy: string | null
        registeredByName: string | null
        registeredAt: string | null
        fileName: string | null
        contentType: string | null
        url: string
      }
    >()
    if (applicationIds.length === 0) return map

    const rows = await AppDataSource.query<
      Array<{
        id: string
        application_id: string
        file_id: string
        document_type: string
        review_status: string
        reviewed_at: Date | string | null
        reference: string | null
        notes: string | null
        registered_by: string | null
        registered_by_name: string | null
        registered_at: Date | string | null
        file_name: string | null
        content_type: string | null
      }>
    >(
      `SELECT DISTINCT ON (document.application_id)
              document.id,
              document.application_id,
              document.file_id,
              document.document_type,
              document.review_status,
              document.reviewed_at,
              document.reference,
              document.notes,
              document.registered_by,
              NULLIF(TRIM(CONCAT(person.given_names, ' ', person.family_names)), '') AS registered_by_name,
              document.registered_at,
              file.original_filename AS file_name,
              file.content_type
         FROM credit.application_documents document
         INNER JOIN documents.files file ON file.id = document.file_id AND file.deleted_at IS NULL
         LEFT JOIN auth.users registrar ON registrar.id = document.registered_by
         LEFT JOIN core.persons person ON person.id = registrar.person_id
        WHERE document.application_id = ANY($1::uuid[])
          AND document.document_type = ANY($2::varchar[])
          AND document.file_id IS NOT NULL
        ORDER BY document.application_id, document.registered_at DESC, document.id DESC`,
      [applicationIds, [...CREDIT_SIGNED_DOCUMENT_TYPES, SIGNED_DOCUMENT_TYPE]],
    )

    for (const row of rows) {
      map.set(row.application_id, {
        id: row.id,
        fileId: row.file_id,
        documentType: row.document_type,
        reviewStatus: row.review_status,
        reviewedAt: isoDateTime(row.reviewed_at),
        reference: row.reference,
        notes: row.notes,
        registeredBy: row.registered_by,
        registeredByName: row.registered_by_name,
        registeredAt: isoDateTime(row.registered_at),
        fileName: row.file_name,
        contentType: row.content_type,
        url: `/credit/applications/${row.application_id}/signed-document`,
      })
    }

    return map
  }

  /** Socios activos para el formulario de recepción en Ventanilla. */
  async listWindowMembers(associationId: string) {
    const rows = await AppDataSource.query<
      Array<{
        id: string
        member_code: string
        given_names: string
        family_names: string
        status: CoreMemberStatus
      }>
    >(
      `SELECT member.id, member.member_code, person.given_names, person.family_names, member.status
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE member.association_id = $1
          AND member.status = 'active'
        ORDER BY member.member_code ASC`,
      [associationId],
    )

    return rows.map((row) => ({
      id: row.id,
      memberCode: row.member_code,
      name: fullName(row),
      status: row.status,
    }))
  }

  /**
   * Guarda una Solicitud de Crédito del formulario oficial (6 secciones / PDF A4)
   * directamente en la bandeja de la Mesa de Crédito (`recibida_comite`).
   * Incluye la evaluación de viabilidad con regla de 3 meses de antigüedad y la
   * tasa vigente configurada en Configuraciones.
   */
  async submitOfficialCreditRequest(
    associationId: string,
    input: SubmitOfficialCreditRequestInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const member = await this.loadMember(manager, associationId, input.memberId)
      if (!ALLOWED_MEMBER_STATUSES.has(member.status)) {
        throw new AppError(
          409,
          'MEMBER_NOT_ELIGIBLE_FOR_CREDIT',
          `El socio no está activo para enviar una solicitud de crédito (estado: ${member.status}).`,
        )
      }

      const policy = await this.resolveOfficialRequestPolicy(manager, associationId, input)
      this.validateApplicationAgainstPolicy(policy, input.amount, input.termMonths)

      const viability = await this.computeMemberViability(manager, member)
      const tasaInteresVigente = await this.getConfiguredInterestRate(manager, associationId)
      const applicationCode = await this.nextApplicationCode(manager)
      const now = new Date()

      const application = await manager.save(
        manager.create(LoanApplication, {
          applicationCode,
          memberId: member.id,
          policyVersionId: policy.id,
          amountRequested: money(input.amount),
          termMonths: input.termMonths,
          purpose: input.purpose.trim(),
          incomeMonthly: null,
          expensesMonthly: null,
          debtsMonthly: null,
          status: CreditApplicationStatus.EN_REVISION_COMITE,
          modalidadPago: input.modalidadPago,
          recommendedAmount: null,
          eligibleMaximumSnapshot: null,
          publicObservations: input.observations?.trim() || null,
          privateObservations: null,
          descripcionPrenda: input.descripcionPrenda?.trim() || null,
          submittedAt: now,
        }),
      )

      // Renovación obligatoria por solicitud: los archivos de cédula y
      // planilla de luz se guardan como documentos nuevos de ESTA solicitud,
      // nunca se reutilizan los de solicitudes anteriores.
      await this.saveApplicationFileDocument(manager, {
        associationId,
        applicationId: application.id,
        memberId: member.id,
        uploadedBy: context.actorUserId!,
        documentType: 'cedula',
        document: input.cedula,
        notes: 'Copia de cédula renovada y cargada para esta solicitud.',
      })
      await this.saveApplicationFileDocument(manager, {
        associationId,
        applicationId: application.id,
        memberId: member.id,
        uploadedBy: context.actorUserId!,
        documentType: 'planilla_luz',
        document: input.planillaLuz,
        notes: 'Planilla de luz renovada y cargada para esta solicitud.',
      })
      if (input.solicitudCredito) {
        await this.saveApplicationFileDocument(manager, {
          associationId,
          applicationId: application.id,
          memberId: member.id,
          uploadedBy: context.actorUserId!,
          documentType: 'solicitud_credito',
          document: input.solicitudCredito,
          notes: 'Solicitud de crédito oficial generada al registrar la solicitud.',
        })
      }

      await manager.save(
        manager.create(EligibilityEvaluation, {
          memberId: member.id,
          applicationId: application.id,
          policyVersionId: policy.id,
          evaluatedBy: context.actorUserId,
          evaluatedAt: now,
          cutoffOn: todayIso(),
          eligible: viability.viable,
          membershipMonths: viability.monthsAsMember,
          paidContributionPeriods: viability.paidDuesCount,
          pendingPeriods: viability.pendingDues,
          countedMisses: viability.overdueDues,
          activeLoans: viability.activeLoans,
          creditHistory:
            viability.overdueLoans > 0 || viability.overdueInstallments > 0
              ? 'late'
              : viability.activeLoans > 0
                ? 'good'
                : 'none',
          monthlyNetCapacity: null,
          maxBySavings: null,
          maxByCapacity: null,
          maxByHistory: null,
          finalMaximum: null,
          reasons: viability.reasons.map((message, index) => ({
            code: `OFFICIAL_VIABILITY_${index + 1}`,
            message,
          })),
          inputsSnapshot: {
            source: 'official_credit_request_form',
            minMembershipMonths: viability.minMembershipMonths,
            monthsAsMember: viability.monthsAsMember,
            memberStatus: viability.memberStatus,
            joinedOn: viability.joinedOn,
            savingsTotal: viability.savingsTotal,
            paidDues: viability.paidDues,
            expectedDues: viability.expectedDues,
            pendingDues: viability.pendingDues,
            overdueDues: viability.overdueDues,
            activeLoans: viability.activeLoans,
            activeOrApprovedLoans: viability.activeOrApprovedLoans,
            overdueLoans: viability.overdueLoans,
            overdueInstallments: viability.overdueInstallments,
            tasaInteresVigente,
            viable: viability.viable,
          },
        }),
      )

      const dictamenNote =
        `Solicitud oficial recibida para Mesa de Crédito. ` +
        `Dictamen: ${viability.viable ? 'Viable' : 'No viable'}. ` +
        `Antigüedad: ${viability.monthsAsMember} meses (mínimo ${viability.minMembershipMonths}). ` +
        `Tasa vigente: ${tasaInteresVigente}% mensual.`

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: null,
        toStatus: CreditApplicationStatus.EN_REVISION_COMITE,
        action: 'official_request_submitted',
        actorUserId: context.actorUserId!,
        actorRole: actorRoleFromContext(context),
        publicNote: dictamenNote,
      })

      return {
        applicationId: application.id,
        applicationCode,
        status: CreditApplicationStatus.EN_REVISION_COMITE,
        memberId: member.id,
        productName: policy.product_name,
        modalidadPago: input.modalidadPago,
        amount: money(input.amount),
        termMonths: input.termMonths,
        tasaInteresVigente,
        viability,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.official_request_submitted',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        applicationCode: result.applicationCode,
        status: result.status,
        memberId: result.memberId,
        productName: result.productName,
        modalidadPago: result.modalidadPago,
        amount: result.amount,
        termMonths: result.termMonths,
        tasaInteresVigente: result.tasaInteresVigente,
        viability: result.viability,
        actorRole: actorRoleFromContext(context),
      },
      reason: 'Registro de Solicitud de Crédito oficial para Mesa de Crédito.',
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return result
  }

  private async getConfiguredInterestRate(
    manager: EntityManager,
    associationId: string,
  ): Promise<string> {
    const configuration = await configurationService.getOrCreate(manager, associationId)
    const configuredInterestRate = Number(configuration.tasaInteresCreditoMensual)
    if (
      !Number.isFinite(configuredInterestRate) ||
      configuredInterestRate < 0 ||
      configuredInterestRate > 100
    ) {
      throw new AppError(
        422,
        'INVALID_CREDIT_INTEREST_RATE',
        'La tasa de interés mensual configurada para créditos no es válida.',
      )
    }
    return configuredInterestRate.toFixed(2)
  }

  private async computeMemberViability(
    manager: EntityManager,
    member: MemberRow,
  ): Promise<MemberViability> {
    const today = todayIso()
    const monthsAsMember = fullMonthsBetween(dateOnly(member.joined_on), today)
    const savingsRaw = await memberSavingsBalance(manager, member.id)
    const savingsCents = moneyToCents(savingsRaw)
    const savingsTotal = money(savingsRaw)

    const dueRows = await manager.query<
      Array<{
        expected: string
        paid: string
        pending_amount: string
        paid_dues: number
        pending_dues: number
        overdue_dues: number
      }>
    >(
      `SELECT COALESCE(SUM(due.expected_amount), 0)::text AS expected,
              COALESCE(SUM(due.paid_amount), 0)::text AS paid,
              COALESCE(SUM(GREATEST(due.expected_amount - due.paid_amount, 0)), 0)::text AS pending_amount,
              COUNT(*) FILTER (WHERE (
                CASE
                  WHEN due.status IN ('waived', 'cancelled') THEN due.status::text
                  WHEN due.paid_amount > 0 AND due.paid_amount >= due.expected_amount THEN 'paid'
                  WHEN CURRENT_DATE <= due.due_on THEN 'pending'
                  ELSE 'overdue'
                END
              ) = 'paid')::int AS paid_dues,
              COUNT(*) FILTER (WHERE (
                CASE
                  WHEN due.status IN ('waived', 'cancelled') THEN due.status::text
                  WHEN due.paid_amount > 0 AND due.paid_amount >= due.expected_amount THEN 'paid'
                  WHEN CURRENT_DATE <= due.due_on THEN 'pending'
                  ELSE 'overdue'
                END
              ) IN ('pending', 'partial'))::int AS pending_dues,
              COUNT(*) FILTER (WHERE (
                CASE
                  WHEN due.status IN ('waived', 'cancelled') THEN due.status::text
                  WHEN due.paid_amount > 0 AND due.paid_amount >= due.expected_amount THEN 'paid'
                  WHEN CURRENT_DATE <= due.due_on THEN 'pending'
                  ELSE 'overdue'
                END
              ) = 'overdue')::int AS overdue_dues
         FROM savings.contribution_dues due
        WHERE due.member_id = $1`,
      [member.id],
    )
    const dues = dueRows[0] ?? {
      expected: '0',
      paid: '0',
      pending_amount: '0',
      paid_dues: 0,
      pending_dues: 0,
      overdue_dues: 0,
    }

    const loanRows = await manager.query<
      Array<{
        active_loans: number
        active_or_approved_loans: number
        overdue_loans: number
      }>
    >(
      `SELECT COUNT(*) FILTER (WHERE loan.status = 'active')::int AS active_loans,
              COUNT(*) FILTER (WHERE loan.status IN ('pending_disbursement', 'active', 'overdue'))::int AS active_or_approved_loans,
              COUNT(*) FILTER (WHERE loan.status = 'overdue')::int AS overdue_loans
         FROM credit.loans loan
        WHERE loan.member_id = $1`,
      [member.id],
    )
    const loans = loanRows[0] ?? {
      active_loans: 0,
      active_or_approved_loans: 0,
      overdue_loans: 0,
    }

    const overdueInstallmentRows = await manager.query<Array<{ count: number }>>(
      `SELECT COUNT(*)::int AS count
         FROM credit.loan_installments installment
         INNER JOIN credit.loans loan ON loan.id = installment.loan_id
        WHERE loan.member_id = $1
          AND installment.status = 'overdue'`,
      [member.id],
    )
    const overdueInstallments = Number(overdueInstallmentRows[0]?.count ?? 0)

    const reasons: string[] = []
    if (member.status !== CoreMemberStatus.ACTIVE) {
      reasons.push(
        `Estado del socio: ${member.status}. Se requiere estado Activo para un crédito.`,
      )
    }
    if (monthsAsMember < OFFICIAL_MIN_MEMBERSHIP_MONTHS) {
      reasons.push(
        `Antigüedad insuficiente: tiene ${monthsAsMember} ${monthsAsMember === 1 ? 'mes' : 'meses'}, se requieren ${OFFICIAL_MIN_MEMBERSHIP_MONTHS} meses.`,
      )
    }
    if (savingsCents <= 0) {
      reasons.push('No registra saldo de ahorro en la Caja.')
    }
    if (Number(dues.overdue_dues) > 0) {
      reasons.push(
        `Registra ${Number(dues.overdue_dues)} cuota(s) de aportación vencida(s) por ${money(dues.pending_amount)}.`,
      )
    }
    if (Number(loans.overdue_loans) > 0 || overdueInstallments > 0) {
      reasons.push(
        `Registra ${Number(loans.overdue_loans)} crédito(s) vencido(s)${overdueInstallments > 0 ? ` y ${overdueInstallments} cuota(s) vencida(s)` : ''}.`,
      )
    }

    return {
      viable: reasons.length === 0,
      reasons,
      memberStatus: member.status,
      joinedOn: dateOnly(member.joined_on),
      monthsAsMember,
      minMembershipMonths: OFFICIAL_MIN_MEMBERSHIP_MONTHS,
      savingsTotal,
      hasSavings: savingsCents > 0,
      paidDues: money(dues.paid),
      expectedDues: money(dues.expected),
      paidDuesCount: Number(dues.paid_dues),
      pendingDues: Number(dues.pending_dues),
      overdueDues: Number(dues.overdue_dues),
      activeLoans: Number(loans.active_loans),
      activeOrApprovedLoans: Number(loans.active_or_approved_loans),
      overdueLoans: Number(loans.overdue_loans),
      overdueInstallments,
    }
  }

  /**
   * Evaluación automática de solvencia del socio usando PostgreSQL:
   * antigüedad mínima (3 meses), aportes/ahorros, multas pendientes y
   * créditos/cuotas vencidas.
   */
  private async computeMemberSolvency(
    manager: EntityManager,
    associationId: string,
    member: MemberRow,
  ): Promise<MemberSolvency> {
    const antiguedadMeses = fullMonthsBetween(dateOnly(member.joined_on), todayIso())
    const cumpleAntiguedad = antiguedadMeses >= OFFICIAL_MIN_MEMBERSHIP_MONTHS

    const [savingsRaw, contributionRows, fineRows, loanRows, overdueLoanRows, overdueInstallmentRows] =
      await Promise.all([
        memberSavingsBalance(manager, member.id),
        manager.query<Array<{ count: number }>>(
          `SELECT COUNT(*)::int AS count
             FROM savings.contribution_dues due
            WHERE due.member_id = $1
              AND due.status NOT IN ('waived', 'cancelled')
              AND due.paid_amount < due.expected_amount`,
          [member.id],
        ),
        manager.query<Array<{ count: number; total: string }>>(
          `SELECT COUNT(*)::int AS count,
                  COALESCE(SUM(fine.amount - fine.paid_amount), 0)::text AS total
             FROM governance.fines fine
             INNER JOIN governance.meetings meeting ON meeting.id = fine.meeting_id
            WHERE fine.member_id = $1
              AND meeting.association_id = $2
              AND fine.status NOT IN ('paid', 'waived', 'cancelled')
              AND fine.paid_amount < fine.amount`,
          [member.id, associationId],
        ),
        manager.query<Array<{ active_count: number; balance: string }>>(
          `SELECT COUNT(*)::int AS active_count,
                  COALESCE(SUM(loan.principal_outstanding + loan.interest_outstanding), 0)::text AS balance
             FROM credit.loans loan
            WHERE loan.member_id = $1
              AND loan.status IN ('active', 'overdue')`,
          [member.id],
        ),
        manager.query<Array<{ count: number }>>(
          `SELECT COUNT(*)::int AS count
             FROM credit.loans loan
            WHERE loan.member_id = $1
              AND loan.status = 'overdue'`,
          [member.id],
        ),
        manager.query<Array<{ count: number }>>(
          `SELECT COUNT(*)::int AS count
             FROM credit.loan_installments installment
             INNER JOIN credit.loans loan ON loan.id = installment.loan_id
            WHERE loan.member_id = $1
              AND loan.status NOT IN ('cancelled', 'written_off')
              AND (
                installment.status = 'overdue'
                OR (
                  installment.status NOT IN ('paid', 'waived')
                  AND installment.due_on < CURRENT_DATE
                )
              )`,
          [member.id],
        ),
      ])

    const ahorroAcumulado = Number(money(savingsRaw))
    const aportesPendientesCount = Number(contributionRows[0]?.count ?? 0)
    const aportesAlDia = aportesPendientesCount === 0
    const multasPendientesCount = Number(fineRows[0]?.count ?? 0)
    const multasPendientesTotal = Number(money(fineRows[0]?.total ?? '0'))
    const sinMultas = multasPendientesCount === 0
    const creditosActivosCount = Number(loanRows[0]?.active_count ?? 0)
    const saldoDeudaTotal = Number(money(loanRows[0]?.balance ?? '0'))
    const cuotasVencidasCount = Number(overdueInstallmentRows[0]?.count ?? 0)
    const sinMora =
      cuotasVencidasCount === 0 && Number(overdueLoanRows[0]?.count ?? 0) === 0
    const dictamenAutomatico: MemberSolvency['dictamenAutomatico'] =
      cumpleAntiguedad &&
      aportesAlDia &&
      sinMultas &&
      sinMora &&
      creditosActivosCount === 0 &&
      saldoDeudaTotal <= 0
        ? 'APTO'
        : 'CON_OBSERVACIONES'

    return {
      antiguedadMeses,
      cumpleAntiguedad,
      ahorroAcumulado,
      aportesPendientesCount,
      aportesAlDia,
      multasPendientesCount,
      multasPendientesTotal,
      sinMultas,
      creditosActivosCount,
      saldoDeudaTotal,
      cuotasVencidasCount,
      sinMora,
      dictamenAutomatico,
    }
  }

  private async listActivePolicyRows(
    manager: EntityManager,
    associationId: string,
  ): Promise<PolicyRow[]> {
    const rows = await manager.query<PolicyRow[]>(
      `SELECT DISTINCT ON (version.product_id)
              version.*,
              product.code AS product_code,
              product.name AS product_name,
              product.description AS product_description,
              product.active AS product_active
         FROM credit.credit_policy_versions version
         INNER JOIN credit.credit_products product ON product.id = version.product_id
        WHERE product.association_id = $1
          AND product.active = true
        ORDER BY version.product_id,
                 (version.effective_from <= CURRENT_DATE
                  AND (version.effective_to IS NULL OR version.effective_to >= CURRENT_DATE)) DESC,
                 version.version DESC`,
      [associationId],
    )
    const today = todayIso()
    return rows.filter((row) => isPolicyEffective(row, today))
  }

  private policyMatchesRequest(
    policy: PolicyRow,
    amount: string,
    termMonths: number,
  ): boolean {
    if (!policy.product_active) return false
    const amountCents = moneyToCents(amount)
    if (amountCents < moneyToCents(policy.min_amount)) return false
    if (policy.max_amount !== null && amountCents > moneyToCents(policy.max_amount)) return false
    if (termMonths < policy.min_term_months || termMonths > policy.max_term_months) return false
    const terms = allowedTerms(policy)
    if (terms && !terms.includes(termMonths)) return false
    if (termMonths % policy.payment_frequency_months !== 0) return false
    return true
  }

  private async resolveOfficialRequestPolicy(
    manager: EntityManager,
    associationId: string,
    input: SubmitOfficialCreditRequestInput,
  ): Promise<PolicyRow> {
    if (input.policyId) {
      const policy = await this.loadPolicyRow(manager, input.policyId, associationId)
      if (!policy) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }
      if (!isPolicyEffective(policy, todayIso())) {
        throw new AppError(
          409,
          'CREDIT_POLICY_NOT_EFFECTIVE',
          `La política del producto "${policy.product_code}" no está vigente.`,
        )
      }
      return policy
    }

    if (input.productId) {
      const policy = await this.loadLatestPolicyForProduct(manager, input.productId, associationId)
      if (!policy) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }
      if (!isPolicyEffective(policy, todayIso())) {
        throw new AppError(
          409,
          'CREDIT_POLICY_NOT_EFFECTIVE',
          `La política del producto "${policy.product_code}" no está vigente.`,
        )
      }
      return policy
    }

    const activePolicies = await this.listActivePolicyRows(manager, associationId)
    if (activePolicies.length === 0) {
      throw new AppError(
        409,
        'NO_ACTIVE_CREDIT_PRODUCT',
        'No hay productos de crédito activos para recibir la solicitud.',
      )
    }

    const normalize = (value: string) =>
      value
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim()
    const requestedType = normalize(input.tipoCredito ?? '')
    let candidates = activePolicies
    if (requestedType) {
      const typed = activePolicies.filter((policy) => {
        const byName = normalize(policy.product_name)
        const byCode = normalize(policy.product_code)
        return (
          byName.includes(requestedType) ||
          requestedType.includes(byName) ||
          byCode.includes(requestedType) ||
          requestedType.includes(byCode)
        )
      })
      if (typed.length > 0) candidates = typed
    }

    return (
      candidates.find((policy) =>
        this.policyMatchesRequest(policy, input.amount, input.termMonths),
      ) ?? candidates[0]!
    )
  }

  /**
   * Recepción de una solicitud física en Ventanilla con checklist documental
   * completo. Crea la solicitud directamente en estado `recibida_comite`.
   */
  async receiveWindowApplication(
    associationId: string,
    input: ReceiveWindowApplicationInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const member = await this.loadMember(manager, associationId, input.memberId)
      if (!ALLOWED_MEMBER_STATUSES.has(member.status)) {
        throw new AppError(
          409,
          'MEMBER_NOT_ELIGIBLE_FOR_CREDIT',
          `El socio no está activo para recibir una solicitud de crédito (estado: ${member.status}).`,
        )
      }

      const productRows = await manager.query<
        Array<{ id: string; code: string; name: string; active: boolean }>
      >(
        `SELECT id, code, name, active
           FROM credit.credit_products
          WHERE id = $1 AND association_id = $2`,
        [input.productId, associationId],
      )
      const product = productRows[0]
      if (!product) {
        throw new AppError(404, 'CREDIT_PRODUCT_NOT_FOUND', 'El producto de crédito no existe.')
      }
      if (!product.active) {
        throw new AppError(409, 'CREDIT_POLICY_INACTIVE', 'El producto de crédito está inactivo.')
      }

      const policy = await this.loadLatestPolicyForProduct(manager, product.id, associationId)
      if (!policy) {
        throw new AppError(
          404,
          'CREDIT_POLICY_NOT_FOUND',
          'El producto de crédito no tiene una política configurada.',
        )
      }
      if (!isPolicyEffective(policy, todayIso())) {
        throw new AppError(
          409,
          'CREDIT_POLICY_NOT_EFFECTIVE',
          `La política del producto "${policy.product_code}" no está vigente.`,
        )
      }

      this.validateApplicationAgainstPolicy(policy, input.amount, input.termMonths)

      const applicationCode = await this.nextApplicationCode(manager)
      const now = new Date()
      const application = await manager.save(
        manager.create(LoanApplication, {
          applicationCode,
          memberId: member.id,
          policyVersionId: policy.id,
          amountRequested: money(input.amount),
          termMonths: input.termMonths,
          purpose: input.purpose,
          incomeMonthly: null,
          expensesMonthly: null,
          debtsMonthly: null,
          status: CreditApplicationStatus.EN_REVISION_COMITE,
          modalidadPago: input.modalidadPago,
          recommendedAmount: null,
          eligibleMaximumSnapshot: null,
          publicObservations: null,
          privateObservations: null,
          submittedAt: now,
        }),
      )

      const folder = `${associationId}/applications/${application.id}`
      for (const document of input.checklist) {
        const stored = decodeUploadedDocument(document, folder)
        if (!stored) {
          throw new AppError(
            422,
            'DOCUMENT_REQUIRED',
            'Cada documento del checklist debe adjuntar un archivo PDF o imagen.',
          )
        }
        const fileId = await persistUploadedFile(manager, {
          associationId,
          memberId: member.id,
          uploadedBy: context.actorUserId!,
          file: stored,
        })
        await manager.save(
          manager.create(ApplicationDocument, {
            applicationId: application.id,
            fileId,
            documentType: document.documentType,
            reviewStatus: 'registered',
            reviewedBy: null,
            reviewedAt: null,
            reference: null,
            notes: 'Recibido en ventanilla',
            registeredBy: context.actorUserId,
            registeredAt: new Date(),
          }),
        )
      }

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: null,
        toStatus: CreditApplicationStatus.EN_REVISION_COMITE,
        action: 'received_window',
        actorUserId: context.actorUserId!,
        actorRole: actorRoleFromContext(context),
        publicNote: 'Solicitud física recibida en ventanilla con checklist documental completo.',
      })

      return {
        applicationId: application.id,
        applicationCode,
        memberId: member.id,
        productName: product.name,
        modalidadPago: input.modalidadPago,
        amount: money(input.amount),
        termMonths: input.termMonths,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.window_application_received',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        applicationCode: result.applicationCode,
        status: CreditApplicationStatus.EN_REVISION_COMITE,
        memberId: result.memberId,
        productName: result.productName,
        modalidadPago: result.modalidadPago,
        amount: result.amount,
        termMonths: result.termMonths,
        actorRole: actorRoleFromContext(context),
        checklist: CREDIT_CHECKLIST_TYPES,
      },
      reason: 'Recepción de solicitud en ventanilla (horario lunes a jueves).',
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return this.getApplication(associationId, result.applicationId)
  }

  async listWindowApplications(
    associationId: string,
    query: ListApplicationsQuery,
  ) {
    const params: unknown[] = [associationId]
    const clauses = ['member.association_id = $1']
    if (query.status) {
      params.push(query.status)
      clauses.push(`application.status = $${params.length}`)
    }
    if (query.memberId) {
      params.push(query.memberId)
      clauses.push(`application.member_id = $${params.length}`)
    }
    const where = clauses.join(' AND ')

    const countRows = await AppDataSource.query<Array<{ total: string }>>(
      `SELECT COUNT(*)::text AS total
         FROM credit.loan_applications application
         INNER JOIN core.members member ON member.id = application.member_id
        WHERE ${where}`,
      params,
    )
    const total = Number(countRows[0]?.total ?? 0)

    const rows = await AppDataSource.query<ApplicationRow[]>(
      `SELECT application.*,
              member.member_code,
              person.given_names,
              person.family_names,
              member.status AS member_status,
              product.id AS product_id,
              product.code AS product_code,
              product.name AS product_name
         FROM credit.loan_applications application
         INNER JOIN core.members member ON member.id = application.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN credit.credit_policy_versions policy ON policy.id = application.policy_version_id
         INNER JOIN credit.credit_products product ON product.id = policy.product_id
        WHERE ${where}
        ORDER BY application.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.limit, (query.page - 1) * query.limit],
    )

    return {
      data: rows.map((row) => this.applicationListItem(row)),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    }
  }

  /**
   * Bandeja del Comité/Mesa de Crédito: solicitudes en `en_revision_comite`
   * pendientes de dictamen, solicitudes en `pendiente_firma` a la espera del
   * documento firmado y el historial ya dictaminado por el Comité.
   */
  async listCommitteeApplications(associationId: string) {
    const rows = await AppDataSource.query<ApplicationRow[]>(
      `SELECT application.*,
              member.member_code,
              person.given_names,
              person.family_names,
              member.status AS member_status,
              product.id AS product_id,
              product.code AS product_code,
              product.name AS product_name
         FROM credit.loan_applications application
         INNER JOIN core.members member ON member.id = application.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN credit.credit_policy_versions policy ON policy.id = application.policy_version_id
         INNER JOIN credit.credit_products product ON product.id = policy.product_id
        WHERE member.association_id = $1
          AND application.status::text IN (
            'en_revision_comite', 'recibida_comite', 'pendiente_firma',
            'en_revision_gerencia', 'por_desembolsar', 'aprobada_gerencia',
            'desembolsado', 'rechazado', 'rechazada_comite', 'rechazada_gerencia'
          )
          AND (
            application.status::text IN ('en_revision_comite', 'recibida_comite', 'pendiente_firma')
            OR EXISTS (
              SELECT 1
                FROM credit.application_decisions decision
               WHERE decision.application_id = application.id
                 AND decision.stage IN ('comite', 'committee')
            )
          )
        ORDER BY application.created_at DESC`,
      [associationId],
    )

    const pendingRows = rows.filter(
      (row) =>
        row.status === CreditApplicationStatus.EN_REVISION_COMITE ||
        row.status === CreditApplicationStatus.RECIBIDA_COMITE,
    )
    const pendingSignatureRows = rows.filter(
      (row) => row.status === CreditApplicationStatus.PENDIENTE_FIRMA,
    )
    const pendingIds = new Set(
      [...pendingRows, ...pendingSignatureRows].map((row) => row.id),
    )
    const history = rows.filter((row) => !pendingIds.has(row.id))
    const ids = rows.map((row) => row.id)
    const [decisions, signedDocuments, documentsByApplication] = await Promise.all([
      this.decisionsForApplications(ids),
      this.signedDocumentsForApplications(ids),
      this.applicationDocumentsForApplications(ids),
    ])
    const tasaInteresVigente = await this.getConfiguredInterestRate(
      AppDataSource.manager,
      associationId,
    )
    const memberCache = new Map<string, MemberRow>()
    const viabilityCache = new Map<string, MemberViability>()
    for (const row of rows) {
      if (!memberCache.has(row.member_id)) {
        const member = await this.loadMember(AppDataSource.manager, associationId, row.member_id)
        memberCache.set(row.member_id, member)
        viabilityCache.set(row.member_id, await this.computeMemberViability(AppDataSource.manager, member))
      }
    }
    const mapItem = (row: ApplicationRow) => {
      const list = decisions.get(row.id) ?? []
      const committeeDecision =
        list.find((item) => item.stage === 'comite' || item.stage === 'committee') ?? null
      return {
        ...this.applicationListItem(row),
        committeeDecision,
        signedDocument: signedDocuments.get(row.id) ?? null,
        documents: documentsByApplication.get(row.id) ?? [],
        viability: viabilityCache.get(row.member_id) ?? null,
        tasaInteresVigente,
      }
    }

    return {
      pendientes: pendingRows.map(mapItem),
      pendientesFirma: pendingSignatureRows.map(mapItem),
      historial: history.map(mapItem),
    }
  }

  /** Aprobación o rechazo en Comité (nivel 1). Solo desde `en_revision_comite`. */
  async committeeReview(
    associationId: string,
    applicationId: string,
    input: CommitteeReviewInput,
    context: AuditContext,
  ) {
    const observation = input.observation?.trim() ?? ''

    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)
      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }
      if (
        row.status !== CreditApplicationStatus.EN_REVISION_COMITE &&
        row.status !== CreditApplicationStatus.RECIBIDA_COMITE
      ) {
        throw new AppError(
          409,
          'INVALID_APPLICATION_TRANSITION',
          `Solo una solicitud en estado EN_REVISION_COMITE puede ser dictaminada por el Comité (estado actual: ${row.status}).`,
        )
      }

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      const policy = await this.loadPolicyRow(manager, application.policyVersionId, associationId)
      if (!policy) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }

      let nextStatus: CreditApplicationStatus
      let approvedAmount: string | null = null
      let reasonText: string
      let formalLoan: {
        id: string
        loanNumber: string
        tasaInteresAplicada: string
        installments: number
      } | null = null

      if (input.decision === 'approve') {
        approvedAmount = money(input.amountApproved ?? application.amountRequested)
        if (
          moneyToCents(approvedAmount) < moneyToCents(policy.min_amount) ||
          (policy.max_amount !== null &&
            moneyToCents(approvedAmount) > moneyToCents(policy.max_amount))
        ) {
          throw new AppError(
            422,
            'APPROVED_AMOUNT_OUT_OF_POLICY',
            policy.max_amount === null
              ? `El monto aprobado debe ser al menos ${money(policy.min_amount)} según el producto ${policy.product_name} (sin tope máximo).`
              : `El monto aprobado debe estar entre ${money(policy.min_amount)} y ${money(policy.max_amount)} según el producto ${policy.product_name}.`,
          )
        }
        if (moneyToCents(approvedAmount) > moneyToCents(application.amountRequested)) {
          throw new AppError(
            422,
            'APPROVED_AMOUNT_EXCEEDS_REQUEST',
            'El monto aprobado por el Comité no puede superar el monto solicitado.',
          )
        }

        const numeroActa = input.numeroActa?.trim() ?? ''
        const ciudad = input.ciudad?.trim() ?? ''
        const fechaReunion = input.fechaReunion ?? todayIso()
        const horaInicio = input.horaInicio?.trim() ?? ''
        const horaFin = input.horaFin?.trim() ?? ''
        const gastosAdministrativos = money(input.gastosAdministrativos ?? '0')
        const desgravamen = money(input.desgravamen ?? '0')
        const descripcionPrenda = input.descripcionPrenda?.trim() ?? ''
        if (
          !numeroActa ||
          !ciudad ||
          !horaInicio ||
          !horaFin ||
          descripcionPrenda.length < 2
        ) {
          throw new AppError(
            422,
            'COMMITTEE_SESSION_DATA_REQUIRED',
            'Completa los datos de la sesión del Comité (acta, ciudad, horas y descripción de la prenda) para generar los documentos oficiales.',
          )
        }
        const votacionComite = normalizeCommitteeVotes(input.votacionComite)
        if (votacionComite.length === 0) {
          throw new AppError(
            422,
            'COMMITTEE_VOTING_REQUIRED',
            'Registra la asistencia y votación de los integrantes del Comité.',
          )
        }
        const votesInFavor = votacionComite.filter((vote) => vote.voto === 'A favor').length
        const votesAgainst = votacionComite.filter((vote) => vote.voto === 'En contra').length
        if (votesInFavor < 1) {
          throw new AppError(
            422,
            'COMMITTEE_QUORUM_REQUIRED',
            'No se alcanza el quórum mínimo: se requiere al menos 1 voto a favor para aprobar en Comité.',
          )
        }
        if (votesInFavor <= votesAgainst) {
          throw new AppError(
            422,
            'COMMITTEE_MAJORITY_REQUIRED',
            `No se alcanza la mayoría a favor (${votesInFavor} a favor · ${votesAgainst} en contra). Se necesitan más votos a favor que en contra para aprobar.`,
          )
        }
        const totalLiquidarCents =
          moneyToCents(approvedAmount) -
          moneyToCents(gastosAdministrativos) -
          moneyToCents(desgravamen)
        if (totalLiquidarCents < 0) {
          throw new AppError(
            422,
            'TOTAL_LIQUIDAR_INVALID',
            'Los gastos administrativos y el desgravamen no pueden superar el monto aprobado.',
          )
        }

        const creditConfiguration = await configurationService.getOrCreate(
          manager,
          associationId,
        )

        application.recommendedAmount = approvedAmount
        application.actaNumero = numeroActa.slice(0, 60)
        application.actaCiudad = ciudad.slice(0, 120)
        application.actaFechaReunion = fechaReunion
        application.actaHoraInicio = horaInicio
        application.actaHoraFin = horaFin
        application.creditoGastosAdministrativos = gastosAdministrativos
        application.creditoDesgravamen = desgravamen
        application.descripcionPrenda = descripcionPrenda
        application.creditoAutoridades = normalizeCreditAuthorities(
          creditConfiguration.creditoAutoridades,
        )
        application.votacionComite = votacionComite
        nextStatus = CreditApplicationStatus.PENDIENTE_FIRMA
        reasonText =
          observation ||
          'Aprobado en Comité. Pendiente de firma del Comité, Garante y Responsable para enviar a Gerencia.'
        const tasaInteresAplicada = await this.getConfiguredInterestRate(manager, associationId)
        formalLoan = await this.createFormalLoanForApprovedApplication(manager, {
          associationId,
          application,
          policy,
          amount: approvedAmount,
          tasaInteresAplicada,
          startDate: fechaReunion,
        })
      } else {
        nextStatus = CreditApplicationStatus.RECHAZADO
        reasonText = observation
      }

      const actorRole = actorRoleFromContext(context)
      const decision = await manager.save(
        manager.create(ApplicationDecision, {
          applicationId: application.id,
          decidedBy: context.actorUserId!,
          decision: input.decision === 'approve' ? 'approved' : 'rejected',
          stage: 'comite',
          actorRole,
          amountApproved: approvedAmount,
          reason: reasonText,
          decidedAt: new Date(),
        }),
      )

      const previous = application.status
      application.status = nextStatus
      await manager.save(application)

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previous,
        toStatus: nextStatus,
        action:
          input.decision === 'approve'
            ? 'committee_approved_pending_signature'
            : 'committee_rejected',
        actorUserId: context.actorUserId!,
        actorRole,
        publicNote: formalLoan
          ? `${reasonText} Crédito formal ${formalLoan.loanNumber} creado (tasa referencial ${formalLoan.tasaInteresAplicada}% mensual; se congela al registrar el desembolso).`
          : reasonText,
      })

      return {
        applicationId: application.id,
        applicationCode: application.applicationCode,
        memberId: application.memberId,
        decisionId: decision.id,
        status: nextStatus,
        amountApproved: approvedAmount,
        reason: reasonText,
        actorRole,
        loanId: formalLoan?.id ?? null,
        loanNumber: formalLoan?.loanNumber ?? null,
        tasaInteresAplicada: formalLoan?.tasaInteresAplicada ?? null,
        installments: formalLoan?.installments ?? 0,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.committee_review_recorded',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        decisionId: result.decisionId,
        stage: 'comite',
        actorRole: result.actorRole,
        status: result.status,
        amountApproved: result.amountApproved,
        loanId: result.loanId,
        loanNumber: result.loanNumber,
        tasaInteresAplicada: result.tasaInteresAplicada,
        installments: result.installments,
        committeeSession: input.decision === 'approve'
          ? {
              numeroActa: input.numeroActa,
              ciudad: input.ciudad,
              fechaReunion: input.fechaReunion,
              horaInicio: input.horaInicio,
              horaFin: input.horaFin,
              gastosAdministrativos: input.gastosAdministrativos,
              desgravamen: input.desgravamen,
              descripcionPrenda: input.descripcionPrenda,
              votacionComite: normalizeCommitteeVotes(input.votacionComite),
            }
          : null,
      },
      reason: result.reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    await notificationsService.createForMember({
      memberId: result.memberId,
      kind: 'credit',
      title:
        result.status === CreditApplicationStatus.PENDIENTE_FIRMA
          ? 'Solicitud aprobada por el Comité de Crédito'
          : 'Solicitud rechazada por el Comité de Crédito',
      message:
        result.status === CreditApplicationStatus.PENDIENTE_FIRMA
          ? `Tu solicitud ${result.applicationCode} fue aprobada por el Comité de Crédito. Queda pendiente la firma del Comité, el Garante y el Responsable para enviarla a Gerencia.`
          : `Tu solicitud ${result.applicationCode} fue rechazada por el Comité de Crédito.`,
      relatedEntityType: 'loan_application',
      relatedEntityId: result.applicationId,
    })

    return this.getApplication(associationId, result.applicationId)
  }

  /** Aprobación/rechazo en Gerencia. Solo desde `en_revision_gerencia`. */
  async managementReview(
    associationId: string,
    applicationId: string,
    input: ManagementReviewInput,
    context: AuditContext,
  ) {
    const observation = input.observation?.trim() ?? ''

    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)
      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }
      if (row.status !== CreditApplicationStatus.EN_REVISION_GERENCIA) {
        throw new AppError(
          409,
          'INVALID_APPLICATION_TRANSITION',
          `Solo una solicitud en estado EN_REVISION_GERENCIA puede ser revisada por Gerencia (estado actual: ${row.status}).`,
        )
      }

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      const policy = await this.loadPolicyRow(manager, application.policyVersionId, associationId)
      if (!policy) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }

      let nextStatus: CreditApplicationStatus
      let approvedAmount: string | null = null
      let reasonText: string

      if (input.decision === 'approve') {
        const signedDocumentRows = await manager.query<Array<{ document_type: string }>>(
          `SELECT DISTINCT document_type
             FROM credit.application_documents
            WHERE application_id = $1
              AND document_type = ANY($2::varchar[])
              AND file_id IS NOT NULL`,
          [applicationId, [...CREDIT_SIGNED_DOCUMENT_TYPES, SIGNED_DOCUMENT_TYPE]],
        )
        const presentSignedTypes = new Set(
          signedDocumentRows.map((item) => item.document_type),
        )
        const hasAllRequiredSigned = CREDIT_SIGNED_DOCUMENT_TYPES.every((type) =>
          presentSignedTypes.has(type),
        )
        const hasLegacySigned = presentSignedTypes.has(SIGNED_DOCUMENT_TYPE)
        if (!hasAllRequiredSigned && !hasLegacySigned) {
          throw new AppError(
            409,
            'SIGNED_DOCUMENT_REQUIRED',
            'Antes de que Gerencia dictamine deben estar subidos los documentos firmados: Resolución, Pagaré y Acta.',
          )
        }

        approvedAmount = money(
          input.amountApproved ?? application.recommendedAmount ?? application.amountRequested,
        )
        if (
          moneyToCents(approvedAmount) < moneyToCents(policy.min_amount) ||
          (policy.max_amount !== null &&
            moneyToCents(approvedAmount) > moneyToCents(policy.max_amount))
        ) {
          throw new AppError(
            422,
            'APPROVED_AMOUNT_OUT_OF_POLICY',
            policy.max_amount === null
              ? `El monto aprobado debe ser al menos ${money(policy.min_amount)} según el producto ${policy.product_name} (sin tope máximo).`
              : `El monto aprobado debe estar entre ${money(policy.min_amount)} y ${money(policy.max_amount)} según el producto ${policy.product_name}.`,
          )
        }
        if (moneyToCents(approvedAmount) > moneyToCents(application.amountRequested)) {
          throw new AppError(
            422,
            'APPROVED_AMOUNT_EXCEEDS_REQUEST',
            'El monto aprobado por Gerencia no puede superar el monto solicitado.',
          )
        }
        application.recommendedAmount = approvedAmount
        nextStatus = CreditApplicationStatus.POR_DESEMBOLSAR
        reasonText =
          observation ||
          'Aprobado por Gerencia. Pasa a POR_DESEMBOLSAR; el desembolso se registra al entregar el capital.'
      } else {
        nextStatus = CreditApplicationStatus.RECHAZADO
        reasonText = observation
      }

      const actorRole = actorRoleFromContext(context)
      const decision = await manager.save(
        manager.create(ApplicationDecision, {
          applicationId: application.id,
          decidedBy: context.actorUserId!,
          decision: input.decision === 'approve' ? 'approved' : 'rejected',
          stage: 'gerencia',
          actorRole,
          amountApproved: approvedAmount,
          reason: reasonText,
          decidedAt: new Date(),
        }),
      )

      const previous = application.status
      application.status = nextStatus
      await manager.save(application)

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previous,
        toStatus: nextStatus,
        action:
          input.decision === 'approve'
            ? 'management_approved_por_desembolsar'
            : 'management_rejected',
        actorUserId: context.actorUserId!,
        actorRole,
        publicNote: reasonText,
      })

      return {
        applicationId: application.id,
        applicationCode: application.applicationCode,
        memberId: application.memberId,
        decisionId: decision.id,
        status: nextStatus,
        amountApproved: approvedAmount,
        reason: reasonText,
        actorRole,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.management_review_recorded',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        decisionId: result.decisionId,
        stage: 'gerencia',
        actorRole: result.actorRole,
        status: result.status,
        amountApproved: result.amountApproved,
      },
      reason: result.reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    await notificationsService.createForMember({
      memberId: result.memberId,
      kind: 'credit',
      title:
        result.status === CreditApplicationStatus.POR_DESEMBOLSAR
          ? 'Crédito aprobado por Gerencia · Por desembolsar'
          : 'Solicitud rechazada por Gerencia',
      message:
        result.status === CreditApplicationStatus.POR_DESEMBOLSAR
          ? `Tu solicitud ${result.applicationCode} fue aprobada por Gerencia por ${result.amountApproved ?? 'el monto solicitado'}. El crédito está POR_DESEMBOLSAR y se activará al registrar la entrega real del capital.`
          : `Tu solicitud ${result.applicationCode} fue rechazada por Gerencia.`,
      relatedEntityType: 'loan_application',
      relatedEntityId: result.applicationId,
    })

    return this.getApplication(associationId, result.applicationId)
  }

  /**
   * Bandeja de Gerencia/Desembolso: solo `en_revision_gerencia`,
   * `por_desembolsar` (alias histórico `aprobada_gerencia`) y `desembolsado`.
   * Nunca solicitudes pendientes de Comité.
   */
  async listManagementApplications(associationId: string) {
    const rows = await AppDataSource.query<ApplicationRow[]>(
      `SELECT application.*,
              member.member_code,
              person.given_names,
              person.family_names,
              member.status AS member_status,
              product.id AS product_id,
              product.code AS product_code,
              product.name AS product_name
         FROM credit.loan_applications application
         INNER JOIN core.members member ON member.id = application.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN credit.credit_policy_versions policy ON policy.id = application.policy_version_id
         INNER JOIN credit.credit_products product ON product.id = policy.product_id
        WHERE member.association_id = $1
          AND application.status::text IN (
            'en_revision_gerencia', 'por_desembolsar', 'aprobada_gerencia', 'desembolsado'
          )
        ORDER BY application.created_at DESC`,
      [associationId],
    )

    const ids = rows.map((row) => row.id)
    const [decisions, signedDocuments, documentsByApplication] = await Promise.all([
      this.decisionsForApplications(ids),
      this.signedDocumentsForApplications(ids),
      this.applicationDocumentsForApplications(ids),
    ])

    const phoneCache = new Map<string, string | null>()
    for (const row of rows) {
      if (!phoneCache.has(row.member_id)) {
        phoneCache.set(
          row.member_id,
          await this.loadMemberPhone(AppDataSource.manager, row.member_id),
        )
      }
    }

    const loanRows =
      ids.length === 0
        ? []
        : await AppDataSource.query<
            Array<{
              application_id: string
              id: string
              loan_number: string
              status: string
              modalidad_pago: string
              tasa_interes_aplicada: string
              disbursed_on: Date | string | null
              maturity_on: Date | string | null
              principal_original: string
              principal_outstanding: string
              interest_outstanding: string
              installments: string
              paid_installments: string
              overdue_installments: string
              paid_principal: string
              paid_interest: string
            }>
          >(
            `SELECT loan.application_id, loan.id, loan.loan_number, loan.status,
                    loan.modalidad_pago, loan.tasa_interes_aplicada::text AS tasa_interes_aplicada,
                    loan.disbursed_on, loan.maturity_on,
                    loan.principal_original::text AS principal_original,
                    loan.principal_outstanding::text AS principal_outstanding,
                    loan.interest_outstanding::text AS interest_outstanding,
                    (SELECT COUNT(*) FROM credit.loan_installments i WHERE i.loan_id = loan.id)::text AS installments,
                    (SELECT COUNT(*) FROM credit.loan_installments i WHERE i.loan_id = loan.id AND i.status = 'paid')::text AS paid_installments,
                    (SELECT COUNT(*) FROM credit.loan_installments i WHERE i.loan_id = loan.id AND i.status NOT IN ('paid', 'waived') AND i.due_on < CURRENT_DATE)::text AS overdue_installments,
                    (SELECT COALESCE(SUM(i.paid_principal), 0) FROM credit.loan_installments i WHERE i.loan_id = loan.id)::text AS paid_principal,
                    (SELECT COALESCE(SUM(i.paid_interest), 0) FROM credit.loan_installments i WHERE i.loan_id = loan.id)::text AS paid_interest
               FROM credit.loans loan
              WHERE loan.application_id = ANY($1::uuid[])`,
            [ids],
          )

    const loanByApplication = new Map(
      loanRows.map((row) => [
        row.application_id,
        {
          id: row.id,
          loanNumber: row.loan_number,
          status: row.status,
          modalidadPago: row.modalidad_pago,
          tasaInteresAplicada: creditRate(row.tasa_interes_aplicada),
          disbursedOn: row.disbursed_on ? dateOnly(row.disbursed_on) : null,
          maturityOn: row.maturity_on ? dateOnly(row.maturity_on) : null,
          principalOriginal: money(row.principal_original),
          principalOutstanding: money(row.principal_outstanding),
          interestOutstanding: money(row.interest_outstanding),
          totalOutstanding: centsToMoney(
            moneyToCents(row.principal_outstanding) + moneyToCents(row.interest_outstanding),
          ),
          paidPrincipal: money(row.paid_principal),
          paidInterest: money(row.paid_interest),
          totalPaid: centsToMoney(
            moneyToCents(row.paid_principal) + moneyToCents(row.paid_interest),
          ),
          installments: Number(row.installments),
          paidInstallments: Number(row.paid_installments),
          overdueInstallments: Number(row.overdue_installments),
        },
      ]),
    )

    const mapItem = (row: ApplicationRow) => ({
      ...this.applicationListItem(row),
      memberPhone: phoneCache.get(row.member_id) ?? null,
      decisions: decisions.get(row.id) ?? [],
      signedDocument: signedDocuments.get(row.id) ?? null,
      documents: documentsByApplication.get(row.id) ?? [],
      loan: loanByApplication.get(row.id) ?? null,
    })

    const porDesembolsar = rows
      .filter(
        (row) =>
          row.status === CreditApplicationStatus.POR_DESEMBOLSAR ||
          row.status === CreditApplicationStatus.APROBADA_GERENCIA,
      )
      .map(mapItem)

    return {
      enRevision: rows
        .filter((row) => row.status === CreditApplicationStatus.EN_REVISION_GERENCIA)
        .map(mapItem),
      porDesembolsar,
      // Alias de compatibilidad para vistas anteriores.
      aprobadas: porDesembolsar,
      desembolsadas: rows
        .filter((row) => row.status === CreditApplicationStatus.DESEMBOLSADO)
        .map(mapItem),
    }
  }

  async createApplication(
    associationId: string,
    input: CreateApplicationInput,
    access: { memberId: string | null; canSeeAll: boolean },
    context: AuditContext,
  ) {
    const memberId = access.canSeeAll ? input.memberId : access.memberId

    if (!memberId) {
      throw new AppError(403, 'FORBIDDEN', 'El usuario no tiene un socio vinculado.')
    }

    if (!access.canSeeAll && input.memberId !== memberId) {
      throw new AppError(403, 'FORBIDDEN', 'No puedes crear solicitudes para otro socio.')
    }

    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const member = await this.loadMember(manager, associationId, memberId)
      if (!ALLOWED_MEMBER_STATUSES.has(member.status)) {
        throw new AppError(
          409,
          'MEMBER_NOT_ELIGIBLE_FOR_CREDIT',
          `El socio no está activo para solicitar crédito (estado: ${member.status}).`,
        )
      }

      const policy = await this.loadPolicyRow(manager, input.policyId, associationId)
      if (!policy) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }

      this.validateApplicationAgainstPolicy(policy, input.amount, input.termMonths, input.guarantorPersonId)

      const applicationCode = await this.nextApplicationCode(manager)
      const now = new Date()

      const application = await manager.save(
        manager.create(LoanApplication, {
          applicationCode,
          memberId: member.id,
          policyVersionId: policy.id,
          amountRequested: money(input.amount),
          termMonths: input.termMonths,
          purpose: input.purpose,
          incomeMonthly: input.monthlyIncome ?? null,
          expensesMonthly: input.monthlyExpenses ?? null,
          debtsMonthly: input.monthlyDebts ?? null,
          status: CreditApplicationStatus.DRAFT,
          recommendedAmount: null,
          eligibleMaximumSnapshot: null,
          publicObservations: input.observations ?? null,
          privateObservations: null,
          submittedAt: null,
        }),
      )

      const eligibility = await this.evaluateEligibilityInManager(manager, associationId, {
        memberId: member.id,
        policyVersionId: policy.id,
        cutoffDate: todayIso(),
        termMonths: input.termMonths,
        amount: input.amount,
        monthlyIncome: input.monthlyIncome,
        monthlyExpenses: input.monthlyExpenses,
        monthlyDebts: input.monthlyDebts,
        applicationId: application.id,
        actorUserId: context.actorUserId,
      })

      if (input.submit && !eligibility.eligible) {
        throw new AppError(
          422,
          'MEMBER_NOT_ELIGIBLE',
          'El socio no cumple las condiciones de elegibilidad para presentar la solicitud.',
          eligibility.reasons.map((item) => ({
            field: item.field ?? 'eligibility',
            message: item.code,
          })),
        )
      }

      if (input.submit && moneyToCents(input.amount) > moneyToCents(eligibility.limits.finalMaximum)) {
        throw new AppError(
          422,
          'AMOUNT_EXCEEDS_ELIGIBLE_LIMIT',
          'El monto solicitado supera el límite elegible.',
          [
            {
              field: 'amount',
              message: `Límite: ${eligibility.limits.finalMaximum}; solicitado: ${input.amount}.`,
            },
          ],
        )
      }

      application.eligibleMaximumSnapshot = eligibility.limits.finalMaximum
      if (input.submit) {
        await this.assertChecklistComplete(manager, application.id)
        application.status = CreditApplicationStatus.PENDIENTE_COMITE
        application.submittedAt = now
      }

      // Se actualiza sin incrementar `version`: la solicitud recién creada debe
      // quedar en versión 1 para el control optimista del primer PATCH.
      await manager.query(
        `UPDATE credit.loan_applications
            SET eligible_maximum_snapshot = $1,
                status = $2,
                submitted_at = $3
          WHERE id = $4`,
        [
          application.eligibleMaximumSnapshot,
          application.status,
          application.submittedAt,
          application.id,
        ],
      )

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: null,
        toStatus: application.status,
        action: input.submit ? 'submitted' : 'created',
        actorUserId: context.actorUserId!,
        publicNote: input.observations ?? null,
      })

      if (input.guarantorPersonId) {
        const persons = await manager.query<Array<{ id: string }>>(
          'SELECT id FROM core.persons WHERE id = $1',
          [input.guarantorPersonId],
        )
        if (!persons[0]) {
          throw new AppError(422, 'GUARANTOR_NOT_FOUND', 'El garante indicado no existe.')
        }

        await manager.save(
          manager.create(ApplicationGuarantor, {
            applicationId: application.id,
            personId: input.guarantorPersonId,
            proposedGuaranteeAmount: money(input.amount),
            status: 'proposed',
            verifiedBy: null,
            verifiedAt: null,
          }),
        )
      }

      if (input.documentIds.length > 0) {
        const files = await manager.query<Array<{ id: string }>>(
          `SELECT id FROM documents.files
            WHERE association_id = $1
              AND id = ANY($2::uuid[])
              AND deleted_at IS NULL`,
          [associationId, input.documentIds],
        )

        if (files.length !== input.documentIds.length) {
          throw new AppError(
            422,
            'DOCUMENT_NOT_FOUND',
            'Uno o más documentos indicados no existen en esta organización.',
          )
        }

        for (const fileId of input.documentIds) {
          await manager.save(
            manager.create(ApplicationDocument, {
              applicationId: application.id,
              fileId,
              documentType: 'support',
              reviewStatus: 'pending',
              reviewedBy: null,
              reviewedAt: null,
            }),
          )
        }
      }

      return {
        applicationId: application.id,
        applicationCode,
        status: application.status,
        eligibleMaximum: eligibility.limits.finalMaximum,
        submitted: input.submit,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.application_created',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        applicationCode: result.applicationCode,
        status: result.status,
        eligibleMaximum: result.eligibleMaximum,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    if (result.submitted) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'credit.application_submitted',
        entitySchema: 'credit',
        entityTable: 'loan_applications',
        entityId: result.applicationId,
        after: {
          applicationCode: result.applicationCode,
          status: result.status,
          eligibleMaximum: result.eligibleMaximum,
        },
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })
    }

    return this.getApplication(associationId, result.applicationId)
  }

  async updateApplication(
    associationId: string,
    applicationId: string,
    input: UpdateApplicationInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)

      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      if (row.status !== CreditApplicationStatus.DRAFT) {
        throw new AppError(
          409,
          'APPLICATION_NOT_EDITABLE',
          `Solo las solicitudes en borrador pueden editarse (estado: ${row.status}).`,
        )
      }

      if (Number(row.version) !== input.version) {
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          'La solicitud fue modificada por otra operación; recargue e intente de nuevo.',
        )
      }

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      const amount = input.amount ?? application.amountRequested
      const termMonths = input.termMonths ?? application.termMonths
      const policy = await this.loadPolicyRow(manager, application.policyVersionId, associationId)

      if (!policy) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }

      this.validateApplicationAgainstPolicy(policy, amount, termMonths)

      application.amountRequested = money(amount)
      application.termMonths = termMonths
      application.purpose = input.purpose ?? application.purpose
      application.incomeMonthly =
        input.monthlyIncome !== undefined ? input.monthlyIncome : application.incomeMonthly
      application.expensesMonthly =
        input.monthlyExpenses !== undefined ? input.monthlyExpenses : application.expensesMonthly
      application.debtsMonthly =
        input.monthlyDebts !== undefined ? input.monthlyDebts : application.debtsMonthly
      application.publicObservations =
        input.observations !== undefined ? input.observations : application.publicObservations

      const eligibility = await this.evaluateEligibilityInManager(manager, associationId, {
        memberId: application.memberId,
        policyVersionId: application.policyVersionId,
        cutoffDate: todayIso(),
        termMonths,
        amount,
        monthlyIncome: application.incomeMonthly ?? undefined,
        monthlyExpenses: application.expensesMonthly ?? undefined,
        monthlyDebts: application.debtsMonthly ?? undefined,
        applicationId: application.id,
        actorUserId: context.actorUserId,
      })

      application.eligibleMaximumSnapshot = eligibility.limits.finalMaximum
      await manager.save(application)

      return { applicationId: application.id, eligibleMaximum: eligibility.limits.finalMaximum }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.application_updated',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: { eligibleMaximum: result.eligibleMaximum },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return this.getApplication(associationId, result.applicationId)
  }

  async submitApplication(
    associationId: string,
    applicationId: string,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)

      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      if (
        row.status !== CreditApplicationStatus.DRAFT &&
        row.status !== CreditApplicationStatus.DOCUMENTS_REQUIRED
      ) {
        throw new AppError(
          409,
          'INVALID_APPLICATION_TRANSITION',
          `No se puede presentar una solicitud en estado ${row.status}.`,
        )
      }

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      const eligibility = await this.evaluateEligibilityInManager(manager, associationId, {
        memberId: application.memberId,
        policyVersionId: application.policyVersionId,
        cutoffDate: todayIso(),
        termMonths: application.termMonths,
        amount: application.amountRequested,
        monthlyIncome: application.incomeMonthly ?? undefined,
        monthlyExpenses: application.expensesMonthly ?? undefined,
        monthlyDebts: application.debtsMonthly ?? undefined,
        applicationId: application.id,
        actorUserId: context.actorUserId,
      })

      if (!eligibility.eligible) {
        throw new AppError(
          422,
          'MEMBER_NOT_ELIGIBLE',
          'El socio no cumple las condiciones de elegibilidad para presentar la solicitud.',
          eligibility.reasons.map((item) => ({
            field: item.field ?? 'eligibility',
            message: item.code,
          })),
        )
      }

      if (
        moneyToCents(application.amountRequested) >
        moneyToCents(eligibility.limits.finalMaximum)
      ) {
        throw new AppError(
          422,
          'AMOUNT_EXCEEDS_ELIGIBLE_LIMIT',
          'El monto solicitado supera el límite elegible.',
          [
            {
              field: 'amount',
              message: `Límite: ${eligibility.limits.finalMaximum}; solicitado: ${money(application.amountRequested)}.`,
            },
          ],
        )
      }

      await this.assertChecklistComplete(manager, application.id)

      const previous = application.status
      application.status = CreditApplicationStatus.PENDIENTE_COMITE
      application.submittedAt = new Date()
      application.eligibleMaximumSnapshot = eligibility.limits.finalMaximum
      await manager.save(application)

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previous,
        toStatus: CreditApplicationStatus.PENDIENTE_COMITE,
        action: 'submitted_to_committee',
        actorUserId: context.actorUserId!,
        publicNote: null,
      })

      return {
        applicationId: application.id,
        applicationCode: application.applicationCode,
        eligibleMaximum: eligibility.limits.finalMaximum,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.application_submitted',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        applicationCode: result.applicationCode,
        status: CreditApplicationStatus.PENDIENTE_COMITE,
        eligibleMaximum: result.eligibleMaximum,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return this.getApplication(associationId, result.applicationId)
  }

  async requestApplicationDocuments(
    associationId: string,
    applicationId: string,
    input: RequestDocumentsInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)

      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      if (
        row.status === CreditApplicationStatus.APPROVED ||
        row.status === CreditApplicationStatus.APROBADO_COMITE ||
        row.status === CreditApplicationStatus.APROBADO_PRESIDENCIA ||
        row.status === CreditApplicationStatus.DESEMBOLSADO ||
        row.status === CreditApplicationStatus.REJECTED ||
        row.status === CreditApplicationStatus.CANCELLED ||
        row.status === CreditApplicationStatus.CLOSED ||
        row.status === CreditApplicationStatus.ACTIVE
      ) {
        throw new AppError(
          409,
          'INVALID_APPLICATION_TRANSITION',
          `No se pueden solicitar documentos en estado ${row.status}.`,
        )
      }

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      for (const documentType of input.documents) {
        await manager.save(
          manager.create(ApplicationDocumentRequest, {
            applicationId: application.id,
            requestedBy: context.actorUserId!,
            documentType,
            note: input.note ?? null,
            status: 'pending',
            requestedAt: new Date(),
            fulfilledAt: null,
          }),
        )
      }

      const previous = application.status
      application.status = CreditApplicationStatus.DOCUMENTS_REQUIRED
      await manager.save(application)

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previous,
        toStatus: CreditApplicationStatus.DOCUMENTS_REQUIRED,
        action: 'documents_requested',
        actorUserId: context.actorUserId!,
        publicNote: input.note ?? null,
      })

      return { applicationId: application.id, documents: input.documents }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.documents_requested',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: { documents: result.documents },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return this.getApplication(associationId, result.applicationId)
  }

  async evaluateApplication(
    associationId: string,
    applicationId: string,
    input: EvaluateApplicationInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)

      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      if (
        ![
          CreditApplicationStatus.SUBMITTED,
          CreditApplicationStatus.DOCUMENTS_REQUIRED,
          CreditApplicationStatus.EVALUATING,
          CreditApplicationStatus.PENDIENTE_COMITE,
        ].includes(row.status)
      ) {
        throw new AppError(
          409,
          'INVALID_APPLICATION_TRANSITION',
          `No se puede evaluar una solicitud en estado ${row.status}.`,
        )
      }

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      if (input.monthlyIncome !== undefined) application.incomeMonthly = input.monthlyIncome
      if (input.monthlyExpenses !== undefined) application.expensesMonthly = input.monthlyExpenses
      if (input.monthlyDebts !== undefined) application.debtsMonthly = input.monthlyDebts

      const eligibility = await this.evaluateEligibilityInManager(manager, associationId, {
        memberId: application.memberId,
        policyVersionId: application.policyVersionId,
        cutoffDate: input.cutoffDate ?? todayIso(),
        termMonths: application.termMonths,
        amount: application.amountRequested,
        monthlyIncome: application.incomeMonthly ?? undefined,
        monthlyExpenses: application.expensesMonthly ?? undefined,
        monthlyDebts: application.debtsMonthly ?? undefined,
        applicationId: application.id,
        actorUserId: context.actorUserId,
      })

      application.eligibleMaximumSnapshot = eligibility.limits.finalMaximum
      application.privateObservations = input.note ?? application.privateObservations

      const previous = application.status
      application.status = CreditApplicationStatus.EVALUATING
      await manager.save(application)

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previous,
        toStatus: CreditApplicationStatus.EVALUATING,
        action: 'evaluated',
        actorUserId: context.actorUserId!,
        privateNote: input.note ?? null,
      })

      return {
        applicationId: application.id,
        evaluationId: eligibility.evaluationId,
        eligible: eligibility.eligible,
        finalMaximum: eligibility.limits.finalMaximum,
        reasons: eligibility.reasons,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.application_evaluated',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        evaluationId: result.evaluationId,
        eligible: result.eligible,
        finalMaximum: result.finalMaximum,
        reasons: result.reasons.map((item) => item.code),
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return this.getApplication(associationId, result.applicationId)
  }

  async recommendApplication(
    associationId: string,
    applicationId: string,
    input: RecommendationInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)

      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      if (
        ![
          CreditApplicationStatus.EVALUATING,
          CreditApplicationStatus.SUBMITTED,
          CreditApplicationStatus.DOCUMENTS_REQUIRED,
          CreditApplicationStatus.PENDIENTE_COMITE,
        ].includes(row.status)
      ) {
        throw new AppError(
          409,
          'INVALID_APPLICATION_TRANSITION',
          `No se puede emitir recomendación en estado ${row.status}.`,
        )
      }

      const evaluationRows = await manager.query<Array<{ id: string }>>(
        `SELECT id FROM credit.eligibility_evaluations
          WHERE application_id = $1
          ORDER BY evaluated_at DESC
          LIMIT 1`,
        [applicationId],
      )

      if (!evaluationRows[0]) {
        throw new AppError(
          409,
          'EVALUATION_REQUIRED',
          'La solicitud requiere una evaluación de elegibilidad previa.',
        )
      }

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      const recommendation = await manager.save(
        manager.create(ApplicationRecommendation, {
          applicationId: application.id,
          evaluationId: evaluationRows[0].id,
          recommendedBy: context.actorUserId!,
          recommendation: input.recommendation,
          recommendedAmount: input.recommendedAmount ?? null,
          reason: input.note,
          recommendedAt: new Date(),
        }),
      )

      if (input.recommendedAmount) {
        application.recommendedAmount = money(input.recommendedAmount)
      }

      const previous = application.status
      application.status = CreditApplicationStatus.RECOMMENDED
      await manager.save(application)

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previous,
        toStatus: CreditApplicationStatus.RECOMMENDED,
        action: `recommendation_${input.recommendation}`,
        actorUserId: context.actorUserId!,
        privateNote: input.note,
      })

      return {
        applicationId: application.id,
        recommendationId: recommendation.id,
        recommendation: input.recommendation,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.recommendation_recorded',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        recommendationId: result.recommendationId,
        recommendation: result.recommendation,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return this.getApplication(associationId, result.applicationId)
  }

  async decideApplication(
    associationId: string,
    applicationId: string,
    input: DecisionInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)

      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      if (
        ![
          CreditApplicationStatus.RECOMMENDED,
          CreditApplicationStatus.PENDIENTE_COMITE,
          CreditApplicationStatus.EVALUATING,
          CreditApplicationStatus.SUBMITTED,
        ].includes(row.status)
      ) {
        throw new AppError(
          409,
          'INVALID_APPLICATION_TRANSITION',
          `La solicitud no está pendiente de revisión del Comité (estado actual: ${row.status}).`,
        )
      }

      await this.assertChecklistComplete(manager, applicationId)

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      let decisionStatus: CreditApplicationStatus
      let approvedAmount: string | null = null

      if (input.decision === 'approve') {
        const eligibility = await this.evaluateEligibilityInManager(manager, associationId, {
          memberId: application.memberId,
          policyVersionId: application.policyVersionId,
          cutoffDate: todayIso(),
          termMonths: application.termMonths,
          amount: application.amountRequested,
          monthlyIncome: application.incomeMonthly ?? undefined,
          monthlyExpenses: application.expensesMonthly ?? undefined,
          monthlyDebts: application.debtsMonthly ?? undefined,
          applicationId: application.id,
          actorUserId: context.actorUserId,
        })

        if (!eligibility.eligible) {
          throw new AppError(
            422,
            'MEMBER_NOT_ELIGIBLE',
            'La elegibilidad cambió y el socio ya no cumple las condiciones.',
            eligibility.reasons.map((item) => ({
              field: item.field ?? 'eligibility',
              message: item.code,
            })),
          )
        }

        approvedAmount = money(
          input.amountApproved ??
            application.recommendedAmount ??
            application.amountRequested,
        )

        if (moneyToCents(approvedAmount) > moneyToCents(eligibility.limits.finalMaximum)) {
          throw new AppError(
            422,
            'AMOUNT_EXCEEDS_ELIGIBLE_LIMIT',
            'El monto aprobado supera el límite elegible.',
            [
              {
                field: 'amountApproved',
                message: `Límite: ${eligibility.limits.finalMaximum}; aprobado: ${approvedAmount}.`,
              },
            ],
          )
        }

        if (moneyToCents(approvedAmount) > moneyToCents(application.amountRequested)) {
          throw new AppError(
            422,
            'APPROVED_AMOUNT_EXCEEDS_REQUEST',
            'El monto aprobado no puede superar el monto solicitado.',
          )
        }

        application.eligibleMaximumSnapshot = eligibility.limits.finalMaximum
        application.recommendedAmount = approvedAmount
        decisionStatus = CreditApplicationStatus.APROBADO_COMITE
      } else {
        decisionStatus = CreditApplicationStatus.REJECTED
      }

      const decision = await manager.save(
        manager.create(ApplicationDecision, {
          applicationId: application.id,
          decidedBy: context.actorUserId!,
          decision: input.decision === 'approve' ? 'approved' : 'rejected',
          stage: 'committee',
          amountApproved: approvedAmount,
          reason: input.note,
          decidedAt: new Date(),
        }),
      )

      const previous = application.status
      application.status = decisionStatus
      await manager.save(application)

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previous,
        toStatus: decisionStatus,
        action: input.decision === 'approve' ? 'approved' : 'rejected',
        actorUserId: context.actorUserId!,
        publicNote: input.note,
      })

      return {
        applicationId: application.id,
        decisionId: decision.id,
        status: decisionStatus,
        amountApproved: approvedAmount,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.decision_recorded',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        decisionId: result.decisionId,
        status: result.status,
        amountApproved: result.amountApproved,
      },
      reason: input.note,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    const detail = await this.getApplication(associationId, result.applicationId)

    await notificationsService.createForMember({
      memberId: detail.member.id,
      kind: 'credit',
      title:
        result.status === CreditApplicationStatus.APROBADO_COMITE
          ? 'Solicitud aprobada por el Comité de Crédito'
          : 'Solicitud de crédito rechazada',
      message:
        result.status === CreditApplicationStatus.APROBADO_COMITE
          ? `Tu solicitud ${detail.applicationCode} fue aprobada por el Comité de Crédito por ${result.amountApproved ?? detail.amountRequested}. Continúa con la aprobación de Presidencia y el desembolso.`
          : `Tu solicitud ${detail.applicationCode} fue revisada y no fue aprobada. Revisa el detalle en Mis solicitudes.`,
      relatedEntityType: 'loan_application',
      relatedEntityId: detail.id,
    })

    return detail
  }

  /**
   * Nivel 1 del flujo: revisión y aprobación/rechazo del Comité de Crédito.
   * Solo se admite de lunes a jueves (hora de Ecuador).
   */
  async committeeDecision(
    associationId: string,
    applicationId: string,
    input: CommitteeDecisionInput,
    context: AuditContext,
  ) {
    assertCommitteeBusinessDay()

    const result = await AppDataSource.transaction(async (manager) => {
      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)
      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      const allowedStatuses: CreditApplicationStatus[] = [
        CreditApplicationStatus.PENDIENTE_COMITE,
        CreditApplicationStatus.SUBMITTED,
        CreditApplicationStatus.DOCUMENTS_REQUIRED,
        CreditApplicationStatus.EVALUATING,
        CreditApplicationStatus.RECOMMENDED,
      ]
      if (!allowedStatuses.includes(row.status)) {
        throw new AppError(
          409,
          'INVALID_APPLICATION_TRANSITION',
          `La solicitud no está pendiente de revisión del Comité (estado actual: ${row.status}).`,
        )
      }

      await this.assertChecklistComplete(manager, applicationId)

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      let nextStatus: CreditApplicationStatus
      let approvedAmount: string | null = null

      if (input.decision === 'approve') {
        const policy = await this.loadPolicyRow(manager, application.policyVersionId, associationId)
        if (!policy) {
          throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
        }

        const eligibility = await this.evaluateEligibilityInManager(manager, associationId, {
          memberId: application.memberId,
          policyVersionId: application.policyVersionId,
          cutoffDate: todayIso(),
          termMonths: application.termMonths,
          amount: application.amountRequested,
          monthlyIncome: application.incomeMonthly ?? undefined,
          monthlyExpenses: application.expensesMonthly ?? undefined,
          monthlyDebts: application.debtsMonthly ?? undefined,
          applicationId: application.id,
          actorUserId: context.actorUserId,
        })
        if (!eligibility.eligible) {
          throw new AppError(
            422,
            'MEMBER_NOT_ELIGIBLE',
            'El socio no cumple las condiciones de elegibilidad para ser aprobado por el Comité.',
            eligibility.reasons.map((item) => ({
              field: item.field ?? 'eligibility',
              message: item.code,
            })),
          )
        }

        approvedAmount = money(
          input.amountApproved ??
            application.recommendedAmount ??
            application.amountRequested,
        )

        if (moneyToCents(approvedAmount) > moneyToCents(eligibility.limits.finalMaximum)) {
          throw new AppError(
            422,
            'AMOUNT_EXCEEDS_ELIGIBLE_LIMIT',
            'El monto aprobado supera el límite elegible.',
            [
              {
                field: 'amountApproved',
                message: `Límite: ${eligibility.limits.finalMaximum}; aprobado: ${approvedAmount}.`,
              },
            ],
          )
        }
        if (moneyToCents(approvedAmount) > moneyToCents(application.amountRequested)) {
          throw new AppError(
            422,
            'APPROVED_AMOUNT_EXCEEDS_REQUEST',
            'El monto aprobado no puede superar el monto solicitado.',
          )
        }
        if (
          moneyToCents(approvedAmount) < moneyToCents(policy.min_amount) ||
          (policy.max_amount !== null &&
            moneyToCents(approvedAmount) > moneyToCents(policy.max_amount))
        ) {
          throw new AppError(
            422,
            'APPROVED_AMOUNT_OUT_OF_POLICY',
            policy.max_amount === null
              ? `El monto aprobado debe ser al menos ${money(policy.min_amount)} según el producto ${policy.product_name} (sin tope máximo).`
              : `El monto aprobado debe estar entre ${money(policy.min_amount)} y ${money(policy.max_amount)} según el producto ${policy.product_name}.`,
          )
        }

        application.eligibleMaximumSnapshot = eligibility.limits.finalMaximum
        application.recommendedAmount = approvedAmount
        nextStatus = CreditApplicationStatus.APROBADO_COMITE
      } else {
        nextStatus = CreditApplicationStatus.REJECTED
      }

      const decision = await manager.save(
        manager.create(ApplicationDecision, {
          applicationId: application.id,
          decidedBy: context.actorUserId!,
          decision: input.decision === 'approve' ? 'approved' : 'rejected',
          stage: 'committee',
          amountApproved: approvedAmount,
          reason: input.note,
          decidedAt: new Date(),
        }),
      )

      const previous = application.status
      application.status = nextStatus
      await manager.save(application)

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previous,
        toStatus: nextStatus,
        action: input.decision === 'approve' ? 'committee_approved' : 'committee_rejected',
        actorUserId: context.actorUserId!,
        publicNote: input.note,
      })

      return {
        applicationId: application.id,
        applicationCode: application.applicationCode,
        memberId: application.memberId,
        decisionId: decision.id,
        status: nextStatus,
        amountApproved: approvedAmount,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.committee_decision_recorded',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        decisionId: result.decisionId,
        stage: 'committee',
        status: result.status,
        amountApproved: result.amountApproved,
      },
      reason: input.note,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    await notificationsService.createForMember({
      memberId: result.memberId,
      kind: 'credit',
      title:
        result.status === CreditApplicationStatus.APROBADO_COMITE
          ? 'Solicitud aprobada por el Comité de Crédito'
          : 'Solicitud de crédito rechazada',
      message:
        result.status === CreditApplicationStatus.APROBADO_COMITE
          ? `Tu solicitud ${result.applicationCode} fue aprobada por el Comité de Crédito por ${result.amountApproved ?? 'el monto solicitado'}. Está pendiente de la aprobación final de Presidencia.`
          : `Tu solicitud ${result.applicationCode} fue revisada por el Comité de Crédito y no fue aprobada.`,
      relatedEntityType: 'loan_application',
      relatedEntityId: result.applicationId,
    })

    return this.getApplication(associationId, result.applicationId)
  }

  /** Nivel 2 del flujo: aprobación final o rechazo por Presidencia. */
  async presidencyDecision(
    associationId: string,
    applicationId: string,
    input: PresidencyDecisionInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)
      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      if (row.status !== CreditApplicationStatus.APROBADO_COMITE) {
        throw new AppError(
          409,
          'COMMITTEE_APPROVAL_REQUIRED',
          `La solicitud debe estar aprobada por el Comité de Crédito antes de pasar a Presidencia (estado actual: ${row.status}).`,
        )
      }

      await this.assertChecklistComplete(manager, applicationId)

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      let nextStatus: CreditApplicationStatus
      let approvedAmount: string | null = null

      if (input.decision === 'approve') {
        const eligibility = await this.evaluateEligibilityInManager(manager, associationId, {
          memberId: application.memberId,
          policyVersionId: application.policyVersionId,
          cutoffDate: todayIso(),
          termMonths: application.termMonths,
          amount: application.amountRequested,
          monthlyIncome: application.incomeMonthly ?? undefined,
          monthlyExpenses: application.expensesMonthly ?? undefined,
          monthlyDebts: application.debtsMonthly ?? undefined,
          applicationId: application.id,
          actorUserId: context.actorUserId,
        })
        if (!eligibility.eligible) {
          throw new AppError(
            422,
            'MEMBER_NOT_ELIGIBLE',
            'La elegibilidad cambió y el socio ya no cumple las condiciones para la aprobación final.',
            eligibility.reasons.map((item) => ({
              field: item.field ?? 'eligibility',
              message: item.code,
            })),
          )
        }

        approvedAmount = money(
          input.amountApproved ??
            application.recommendedAmount ??
            application.amountRequested,
        )
        const committeeCap =
          application.recommendedAmount ?? application.amountRequested

        if (moneyToCents(approvedAmount) > moneyToCents(committeeCap)) {
          throw new AppError(
            422,
            'APPROVED_AMOUNT_EXCEEDS_COMMITTEE',
            'Presidencia no puede aprobar un monto superior al aprobado por el Comité de Crédito.',
            [
              {
                field: 'amountApproved',
                message: `Aprobado por Comité: ${money(committeeCap)}; monto indicado: ${approvedAmount}.`,
              },
            ],
          )
        }
        if (moneyToCents(approvedAmount) > moneyToCents(eligibility.limits.finalMaximum)) {
          throw new AppError(
            422,
            'AMOUNT_EXCEEDS_ELIGIBLE_LIMIT',
            'El monto aprobado supera el límite elegible vigente.',
          )
        }

        application.eligibleMaximumSnapshot = eligibility.limits.finalMaximum
        application.recommendedAmount = approvedAmount
        nextStatus = CreditApplicationStatus.APROBADO_PRESIDENCIA
      } else {
        nextStatus = CreditApplicationStatus.REJECTED
      }

      const decision = await manager.save(
        manager.create(ApplicationDecision, {
          applicationId: application.id,
          decidedBy: context.actorUserId!,
          decision: input.decision === 'approve' ? 'approved' : 'rejected',
          stage: 'presidency',
          amountApproved: approvedAmount,
          reason: input.note,
          decidedAt: new Date(),
        }),
      )

      const previous = application.status
      application.status = nextStatus
      await manager.save(application)

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previous,
        toStatus: nextStatus,
        action:
          input.decision === 'approve'
            ? 'presidency_approved'
            : 'presidency_rejected',
        actorUserId: context.actorUserId!,
        publicNote: input.note,
      })

      return {
        applicationId: application.id,
        applicationCode: application.applicationCode,
        memberId: application.memberId,
        decisionId: decision.id,
        status: nextStatus,
        amountApproved: approvedAmount,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.presidency_decision_recorded',
      entitySchema: 'credit',
      entityTable: 'loan_applications',
      entityId: result.applicationId,
      after: {
        decisionId: result.decisionId,
        stage: 'presidency',
        status: result.status,
        amountApproved: result.amountApproved,
      },
      reason: input.note,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    await notificationsService.createForMember({
      memberId: result.memberId,
      kind: 'credit',
      title:
        result.status === CreditApplicationStatus.APROBADO_PRESIDENCIA
          ? 'Solicitud aprobada por Presidencia'
          : 'Solicitud de crédito rechazada',
      message:
        result.status === CreditApplicationStatus.APROBADO_PRESIDENCIA
          ? `Tu solicitud ${result.applicationCode} recibió la aprobación final de Presidencia por ${result.amountApproved ?? 'el monto solicitado'}. La tesorería continuará con el desembolso.`
          : `Tu solicitud ${result.applicationCode} no recibió la aprobación final de Presidencia.`,
      relatedEntityType: 'loan_application',
      relatedEntityId: result.applicationId,
    })

    return this.getApplication(associationId, result.applicationId)
  }

  /**
   * Crea el crédito formal y su cronograma al aprobar en Mesa de Crédito,
   * congelando la tasa vigente configurada. Queda en estado
   * `pending_disbursement` para que aparezca en Nómina y Cronograma; el
   * desembolso posterior reutiliza este mismo crédito y lo activa.
   */
  private async createFormalLoanForApprovedApplication(
    manager: EntityManager,
    input: {
      associationId: string
      application: LoanApplication
      policy: PolicyRow
      amount: string
      tasaInteresAplicada: string
      startDate: string
    },
  ): Promise<{
    id: string
    loanNumber: string
    tasaInteresAplicada: string
    installments: number
  }> {
    const principalCents = moneyToCents(input.amount)
    const principal = centsToMoney(principalCents)
    const fund = await getFundForUpdate(manager, input.associationId, 'loan')
    const modalidadPago =
      input.application.modalidadPago || input.policy.modalidad_pago || 'CAPITAL_MAS_INTERES'
    const amortizationMethod = modalityAmortizationMethod(modalidadPago)
    const schedule = buildSchedule({
      principalCents,
      termMonths: input.application.termMonths,
      paymentFrequencyMonths: input.policy.payment_frequency_months,
      interestRatePercent: input.tasaInteresAplicada,
      ratePeriod: 'monthly',
      amortizationMethod,
      startDate: input.startDate,
    })

    const existing = await manager.findOne(Loan, {
      where: { applicationId: input.application.id },
      lock: { mode: 'pessimistic_write' },
    })

    let loan: Loan
    if (existing) {
      if (existing.status !== CreditLoanStatus.PENDING_DISBURSEMENT) {
        throw new AppError(
          409,
          'LOAN_ALREADY_CREATED',
          `La solicitud ya tiene un crédito formal en estado ${existing.status}.`,
        )
      }
      loan = existing
      loan.policyVersionId = input.policy.id
      loan.fundId = fund.id
      loan.principalOriginal = principal
      loan.principalOutstanding = principal
      loan.interestOutstanding = '0.00'
      loan.interestRatePercent = input.tasaInteresAplicada
      loan.tasaInteresAplicada = input.tasaInteresAplicada
      loan.ratePeriod = 'monthly'
      loan.rateConvention = input.policy.rate_convention
      loan.amortizationMethod = amortizationMethod
      loan.paymentFrequencyMonths = input.policy.payment_frequency_months
      loan.termMonths = input.application.termMonths
      loan.status = CreditLoanStatus.PENDING_DISBURSEMENT
      loan.modalidadPago = modalidadPago
      loan.disbursedOn = null
      loan.maturityOn = addMonthsIso(input.startDate, input.application.termMonths)
      loan.scheduleVersion = 1
      await manager.save(loan)
      await manager.query('DELETE FROM credit.loan_installments WHERE loan_id = $1', [loan.id])
    } else {
      const loanNumber = await this.nextLoanNumber(manager)
      loan = await manager.save(
        manager.create(Loan, {
          loanNumber,
          applicationId: input.application.id,
          memberId: input.application.memberId,
          policyVersionId: input.policy.id,
          fundId: fund.id,
          disbursementId: null,
          principalOriginal: principal,
          principalOutstanding: principal,
          interestOutstanding: '0.00',
          interestRatePercent: input.tasaInteresAplicada,
          tasaInteresAplicada: input.tasaInteresAplicada,
          ratePeriod: 'monthly',
          rateConvention: input.policy.rate_convention,
          amortizationMethod,
          paymentFrequencyMonths: input.policy.payment_frequency_months,
          termMonths: input.application.termMonths,
          status: CreditLoanStatus.PENDING_DISBURSEMENT,
          modalidadPago,
          disbursedOn: null,
          maturityOn: addMonthsIso(input.startDate, input.application.termMonths),
          scheduleVersion: 1,
        }),
      )
    }

    for (const installment of schedule) {
      await manager.save(
        manager.create(LoanInstallment, {
          loanId: loan.id,
          scheduleVersion: 1,
          installmentNo: installment.installmentNo,
          dueOn: installment.dueOn,
          openingPrincipal: centsToMoney(installment.openingPrincipalCents),
          plannedPrincipal: centsToMoney(installment.plannedPrincipalCents),
          plannedInterest: centsToMoney(installment.plannedInterestCents),
          plannedPayment: centsToMoney(installment.plannedPaymentCents),
          paidPrincipal: '0.00',
          paidInterest: '0.00',
          status: CreditInstallmentStatus.PENDING,
        }),
      )
    }

    return {
      id: loan.id,
      loanNumber: loan.loanNumber,
      tasaInteresAplicada: input.tasaInteresAplicada,
      installments: schedule.length,
    }
  }

  async disburseApplication(
    associationId: string,
    applicationId: string,
    input: DisburseInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ) {
    const key = idempotencyKey ?? input.idempotencyKey ?? null

    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const reservation = await beginIdempotency(manager, {
        associationId,
        actorUserId: context.actorUserId,
        operation: 'credit.application.disburse',
        key,
        request: {
          applicationId,
          disbursementDate: input.disbursementDate,
          method: input.method,
          destinationMasked: input.destinationMasked ?? null,
        },
      })

      if (reservation.existingResourceId) {
        return { loanId: reservation.existingResourceId, created: false, audit: null }
      }

      const row = await this.loadApplicationRow(manager, associationId, applicationId, true)

      if (!row) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      if (
        row.status !== CreditApplicationStatus.POR_DESEMBOLSAR &&
        row.status !== CreditApplicationStatus.APROBADA_GERENCIA
      ) {
        throw new AppError(
          409,
          'APPLICATION_NOT_APPROVED',
          `Solo se puede desembolsar una solicitud en estado POR_DESEMBOLSAR (estado actual: ${row.status}).`,
        )
      }

      const application = await manager.findOne(LoanApplication, {
        where: { id: applicationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!application) {
        throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
      }

      const decisionRows = await manager.query<Array<{ amount_approved: string | null }>>(
        `SELECT amount_approved::text AS amount_approved
           FROM credit.application_decisions
          WHERE application_id = $1
            AND decision = 'approved'
            AND stage = 'gerencia'
          ORDER BY decided_at DESC
          LIMIT 1`,
        [applicationId],
      )

      if (!decisionRows[0]?.amount_approved) {
        throw new AppError(
          409,
          'APPROVED_AMOUNT_NOT_FOUND',
          'La solicitud no tiene un monto aprobado por Gerencia registrado.',
        )
      }

      const amount = money(decisionRows[0].amount_approved)
      const principalCents = moneyToCents(amount)

      const member = await this.loadMember(manager, associationId, application.memberId)
      if (!ALLOWED_MEMBER_STATUSES.has(member.status)) {
        throw new AppError(
          409,
          'MEMBER_NOT_ELIGIBLE_FOR_CREDIT',
          `El socio no está activo para el desembolso (estado: ${member.status}).`,
        )
      }

      const policy = await this.loadPolicyRow(manager, application.policyVersionId, associationId)
      if (!policy) {
        throw new AppError(404, 'CREDIT_POLICY_NOT_FOUND', 'La política de crédito no existe.')
      }

      const existingLoan = await manager.findOne(Loan, {
        where: { applicationId: application.id },
        lock: { mode: 'pessimistic_write' },
      })
      // La tasa congelada en la aprobación del Comité (y usada en el Pagaré) se
      // conserva al registrar el desembolso; si no existe, se toma la tasa
      // mensual vigente configurada y queda congelada desde aquí.
      const frozenRate = existingLoan?.tasaInteresAplicada?.trim()
      const tasaInteresAplicada =
        frozenRate && Number.isFinite(Number(frozenRate))
          ? creditRate(frozenRate)
          : await this.getConfiguredInterestRate(manager, associationId)

      const eligibility = await this.evaluateEligibilityInManager(manager, associationId, {
        memberId: application.memberId,
        policyVersionId: application.policyVersionId,
        cutoffDate: input.disbursementDate,
        termMonths: application.termMonths,
        amount,
        monthlyIncome: application.incomeMonthly ?? undefined,
        monthlyExpenses: application.expensesMonthly ?? undefined,
        monthlyDebts: application.debtsMonthly ?? undefined,
        applicationId: application.id,
        actorUserId: context.actorUserId,
      })

      // La solicitud actual todavía no cuenta como préstamo activo; el límite
      // se valida contra el monto aprobado y el máximo recalculado.
      if (moneyToCents(amount) > moneyToCents(eligibility.limits.finalMaximum)) {
        throw new AppError(
          422,
          'AMOUNT_EXCEEDS_ELIGIBLE_LIMIT',
          'La elegibilidad cambió: el monto aprobado supera el límite vigente.',
          [
            {
              field: 'amount',
              message: `Límite: ${eligibility.limits.finalMaximum}; aprobado: ${amount}.`,
            },
          ],
        )
      }

      const fund = await getFundForUpdate(manager, associationId, 'loan')
      const accounts = await getFundAccounts(manager, fund)
      const creditAccounts = await this.ensureCreditAccounts(manager, fund)

      await assertPeriodOpen(manager, fund.id, input.disbursementDate)

      const cashCents = moneyToCents(await cashBalance(manager, accounts.cash.id))
      if (principalCents > cashCents) {
        throw new AppError(
          422,
          'INSUFFICIENT_FUNDS',
          'El fondo de crédito no tiene saldo de caja suficiente para el desembolso.',
          [
            {
              field: 'amount',
              message: `Caja disponible: ${centsToMoney(cashCents)}; desembolso: ${centsToMoney(principalCents)}.`,
            },
          ],
        )
      }

      const modalidadPago = application.modalidadPago
      const amortizationMethod = modalityAmortizationMethod(modalidadPago)
      const schedule = buildSchedule({
        principalCents,
        termMonths: application.termMonths,
        paymentFrequencyMonths: policy.payment_frequency_months,
        interestRatePercent: tasaInteresAplicada,
        ratePeriod: 'monthly',
        amortizationMethod,
        startDate: input.disbursementDate,
      })

      let loan: Loan
      let loanNumber: string

      if (existingLoan) {
        if (existingLoan.status !== CreditLoanStatus.PENDING_DISBURSEMENT) {
          throw new AppError(
            409,
            'LOAN_NOT_PENDING_DISBURSEMENT',
            `El crédito formal ya no está pendiente de desembolso (estado: ${existingLoan.status}).`,
          )
        }
        const paidRows = await manager.query<Array<{ count: string }>>(
          `SELECT COUNT(*)::text AS count
             FROM credit.loan_installments
            WHERE loan_id = $1
              AND (paid_principal > 0 OR paid_interest > 0)`,
          [existingLoan.id],
        )
        if (Number(paidRows[0]?.count ?? 0) > 0) {
          throw new AppError(
            409,
            'LOAN_HAS_PAYMENTS',
            'El crédito formal ya tiene pagos registrados y no puede recalcularse.',
          )
        }

        loan = existingLoan
        loan.policyVersionId = application.policyVersionId
        loan.fundId = fund.id
        loan.principalOriginal = centsToMoney(principalCents)
        loan.principalOutstanding = centsToMoney(principalCents)
        loan.interestOutstanding = '0.00'
        loan.interestRatePercent = tasaInteresAplicada
        loan.tasaInteresAplicada = tasaInteresAplicada
        loan.ratePeriod = 'monthly'
        loan.rateConvention = policy.rate_convention
        loan.amortizationMethod = amortizationMethod
        loan.paymentFrequencyMonths = policy.payment_frequency_months
        loan.termMonths = application.termMonths
        loan.status = CreditLoanStatus.ACTIVE
        loan.modalidadPago = modalidadPago
        loan.disbursedOn = input.disbursementDate
        loan.maturityOn = addMonthsIso(input.disbursementDate, application.termMonths)
        loan.scheduleVersion = 1
        loan = await manager.save(loan)
        loanNumber = loan.loanNumber
        await manager.query('DELETE FROM credit.loan_installments WHERE loan_id = $1', [loan.id])
      } else {
        loanNumber = await this.nextLoanNumber(manager)
        loan = await manager.save(
          manager.create(Loan, {
            loanNumber,
            applicationId: application.id,
            memberId: application.memberId,
            policyVersionId: application.policyVersionId,
            fundId: fund.id,
            disbursementId: null,
            principalOriginal: centsToMoney(principalCents),
            principalOutstanding: centsToMoney(principalCents),
            interestOutstanding: '0.00',
            interestRatePercent: tasaInteresAplicada,
            tasaInteresAplicada,
            ratePeriod: 'monthly',
            rateConvention: policy.rate_convention,
            amortizationMethod,
            paymentFrequencyMonths: policy.payment_frequency_months,
            termMonths: application.termMonths,
            status: CreditLoanStatus.ACTIVE,
            modalidadPago,
            disbursedOn: input.disbursementDate,
            maturityOn: addMonthsIso(input.disbursementDate, application.termMonths),
            scheduleVersion: 1,
          }),
        )
      }

      for (const installment of schedule) {
        await manager.save(
          manager.create(LoanInstallment, {
            loanId: loan.id,
            scheduleVersion: 1,
            installmentNo: installment.installmentNo,
            dueOn: installment.dueOn,
            openingPrincipal: centsToMoney(installment.openingPrincipalCents),
            plannedPrincipal: centsToMoney(installment.plannedPrincipalCents),
            plannedInterest: centsToMoney(installment.plannedInterestCents),
            plannedPayment: centsToMoney(installment.plannedPaymentCents),
            paidPrincipal: '0.00',
            paidInterest: '0.00',
            status: CreditInstallmentStatus.PENDING,
          }),
        )
      }

      const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
      const { entry } = await createJournalEntry(manager, {
        fundId: fund.id,
        entryNumber,
        bookedOn: input.disbursementDate,
        description: `Desembolso de crédito ${loanNumber} · ${member.member_code}`,
        sourceType: 'loan_disbursement',
        sourceId: loan.id,
        createdBy: context.actorUserId ?? member.id,
        postedBy: context.actorUserId ?? member.id,
        lines: [
          {
            accountId: creditAccounts.receivableId,
            memberId: member.id,
            loanId: loan.id,
            debitCents: principalCents,
            creditCents: 0,
            note: `Cartera de crédito ${loanNumber}`,
          },
          {
            accountId: accounts.cash.id,
            memberId: member.id,
            loanId: loan.id,
            debitCents: 0,
            creditCents: principalCents,
            note: `Desembolso ${loanNumber}`,
          },
        ],
      })

      const disbursement = await manager.save(
        manager.create(Disbursement, {
          fundId: fund.id,
          cashAccountId: accounts.cashAccount.id,
          kind: 'loan_disbursement',
          amount: centsToMoney(principalCents),
          method: input.method,
          destinationMasked: input.destinationMasked ?? null,
          paymentReference: loanNumber,
          status: 'executed',
          approvedBy: context.actorUserId,
          executedBy: context.actorUserId,
          executedAt: new Date(),
          journalEntryId: entry.id,
          idempotencyKeyHmac: key ? hmacHex(key) : null,
        }),
      )

      loan.disbursementId = disbursement.id
      await manager.save(loan)

      await manager.query(
        'UPDATE finance.journal_entries SET source_id = $1 WHERE id = $2',
        [disbursement.id, entry.id],
      )

      const previousStatus = application.status
      application.status = CreditApplicationStatus.DESEMBOLSADO
      await manager.save(application)

      await this.recordStatusEvent(manager, {
        applicationId: application.id,
        fromStatus: previousStatus,
        toStatus: CreditApplicationStatus.DESEMBOLSADO,
        action: 'disbursed',
        actorUserId: context.actorUserId!,
        actorRole: actorRoleFromContext(context),
        publicNote: `Crédito ${loanNumber} desembolsado (${modalidadPago}). Tasa congelada: ${tasaInteresAplicada}% mensual. Crédito ACTIVO en Nómina y Cronograma.`,
      })

      await completeIdempotency(manager, reservation.record, loan.id, 201)

      return {
        loanId: loan.id,
        created: true,
        audit: {
          loanId: loan.id,
          loanNumber,
          applicationCode: application.applicationCode,
          amount,
          modalidadPago,
          amortizationMethod,
          tasaInteresAplicada,
          actorRole: actorRoleFromContext(context),
          entryNumber,
          journalEntryId: entry.id,
          disbursementId: disbursement.id,
          memberId: member.id,
          memberCode: member.member_code,
          installments: schedule.length,
          cashBefore: centsToMoney(cashCents),
          cashAfter: centsToMoney(cashCents - principalCents),
        },
      }
    })

    if (result.audit) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'credit.loan_disbursed',
        entitySchema: 'credit',
        entityTable: 'loans',
        entityId: result.loanId,
        after: result.audit,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })

      await notificationsService.createForMember({
        memberId: result.audit.memberId,
        kind: 'credit',
        title: 'Crédito desembolsado',
        message: `Se desembolsó el préstamo ${result.audit.loanNumber} por ${result.audit.amount}. El cronograma de cuotas ya está disponible en Mis créditos.`,
        relatedEntityType: 'loan',
        relatedEntityId: result.loanId,
      })
    }

    return {
      loan: await this.getLoan(associationId, result.loanId),
      created: result.created,
    }
  }

  // ------------------------------- Préstamos ------------------------------

  async listLoans(
    associationId: string,
    query: ListLoansQuery,
    access: { memberId: string | null; canSeeAll: boolean },
  ) {
    if (!access.canSeeAll && !access.memberId) {
      throw new AppError(403, 'FORBIDDEN', 'El usuario no tiene un socio vinculado.')
    }

    if (!access.canSeeAll && query.memberId && query.memberId !== access.memberId) {
      throw new AppError(403, 'FORBIDDEN', 'No puedes consultar préstamos de otro socio.')
    }

    const params: unknown[] = [associationId]
    const clauses = ['member.association_id = $1']

    const memberFilter = access.canSeeAll ? query.memberId : access.memberId
    if (memberFilter) {
      params.push(memberFilter)
      clauses.push(`loan.member_id = $${params.length}`)
    }

    if (query.status) {
      params.push(query.status)
      clauses.push(`loan.status = $${params.length}`)
    }

    const where = clauses.join(' AND ')

    const countRows = await AppDataSource.query<Array<{ total: string }>>(
      `SELECT COUNT(*)::text AS total
         FROM credit.loans loan
         INNER JOIN core.members member ON member.id = loan.member_id
        WHERE ${where}`,
      params,
    )
    const total = Number(countRows[0]?.total ?? 0)

    const rows = await AppDataSource.query<LoanRow[]>(
      `SELECT loan.*,
              member.member_code,
              person.given_names,
              person.family_names,
              fund.code AS fund_code,
              fund.name AS fund_name
         FROM credit.loans loan
         INNER JOIN core.members member ON member.id = loan.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN finance.funds fund ON fund.id = loan.fund_id
        WHERE ${where}
        ORDER BY loan.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.limit, (query.page - 1) * query.limit],
    )

    return {
      data: rows.map((row) => this.loanListItem(row)),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    }
  }

  async getLoan(associationId: string, loanId: string) {
    const row = await this.loadLoanRow(AppDataSource.manager, associationId, loanId)

    if (!row) {
      throw new AppError(404, 'LOAN_NOT_FOUND', 'El préstamo no existe.')
    }

    const [summaryRows, installments, accruals, receipts, disbursements] = await Promise.all([
      AppDataSource.query<
        Array<{
          installments: string
          paid_installments: string
          overdue_installments: string
          next_due_on: string | null
          total_interest: string
          paid_interest: string
          paid_principal: string
          total_payable: string
          total_paid: string
          remaining_interest: string
          remaining_payable: string
        }>
      >(
        `SELECT COUNT(*)::text AS installments,
                COUNT(*) FILTER (WHERE status = 'paid')::text AS paid_installments,
                COUNT(*) FILTER (
                  WHERE status NOT IN ('paid', 'waived') AND due_on < CURRENT_DATE
                )::text AS overdue_installments,
                MIN(due_on) FILTER (WHERE status <> 'paid' AND status <> 'waived') AS next_due_on,
                COALESCE(SUM(planned_interest), 0)::text AS total_interest,
                COALESCE(SUM(paid_interest), 0)::text AS paid_interest,
                COALESCE(SUM(paid_principal), 0)::text AS paid_principal,
                COALESCE(SUM(planned_payment), 0)::text AS total_payable,
                COALESCE(SUM(paid_principal + paid_interest), 0)::text AS total_paid,
                COALESCE(SUM(GREATEST(planned_interest - paid_interest, 0)), 0)::text AS remaining_interest,
                COALESCE(SUM(GREATEST(planned_payment - paid_principal - paid_interest, 0)), 0)::text AS remaining_payable
           FROM credit.loan_installments
          WHERE loan_id = $1`,
        [loanId],
      ),
      this.installmentsForLoan(loanId),
      this.accrualsForLoan(loanId),
      AppDataSource.query<
        Array<{
          id: string
          receipt_number: string
          gross_amount: string
          payment_method: string
          medio_pago: string
          capital_amount: string
          interest_amount: string
          penalty_amount: string
          received_on: string
          status: string
        }>
      >(
        `SELECT receipt.id, receipt.receipt_number, receipt.gross_amount::text AS gross_amount,
                receipt.payment_method, receipt.medio_pago,
                receipt.capital_amount::text AS capital_amount,
                receipt.interest_amount::text AS interest_amount,
                receipt.penalty_amount::text AS penalty_amount,
                receipt.received_on, receipt.status
           FROM finance.payment_receipts receipt
           INNER JOIN finance.payment_allocations allocation ON allocation.receipt_id = receipt.id
           INNER JOIN credit.loan_installments installment ON installment.id = allocation.loan_installment_id
          WHERE installment.loan_id = $1
          GROUP BY receipt.id
          ORDER BY receipt.received_on DESC, receipt.created_at DESC`,
        [loanId],
      ),
      AppDataSource.query<
        Array<{
          id: string
          payment_reference: string | null
          method: string
          amount: string
          destination_masked: string | null
          status: string
          executed_at: Date | string | null
          entry_number: string | null
        }>
      >(
        `SELECT disbursement.id,
                disbursement.payment_reference,
                disbursement.method,
                disbursement.amount::text AS amount,
                disbursement.destination_masked,
                disbursement.status,
                disbursement.executed_at,
                journal.entry_number
           FROM finance.disbursements disbursement
           LEFT JOIN finance.journal_entries journal ON journal.id = disbursement.journal_entry_id
          WHERE disbursement.id = $1`,
        [row.disbursement_id],
      ),
    ])

    const summary = summaryRows[0]
    const disbursement = disbursements[0]

    return {
      ...this.loanListItem(row),
      policyVersionId: row.policy_version_id,
      disbursementId: row.disbursement_id,
      scheduleVersion: Number(row.schedule_version),
      version: Number(row.version),
      maturityOn: row.maturity_on ? dateOnly(row.maturity_on) : null,
      summary: {
        installments: Number(summary?.installments ?? 0),
        paidInstallments: Number(summary?.paid_installments ?? 0),
        overdueInstallments: Number(summary?.overdue_installments ?? 0),
        nextDueOn: summary?.next_due_on ? dateOnly(summary.next_due_on) : null,
        totalInterest: money(summary?.total_interest),
        paidInterest: money(summary?.paid_interest),
        paidPrincipal: money(summary?.paid_principal),
        totalPaid: money(summary?.total_paid),
        remainingInterest: money(summary?.remaining_interest),
        remainingPayable: money(summary?.remaining_payable),
        totalPayable: money(summary?.total_payable),
      },
      disbursement: disbursement
        ? {
            id: disbursement.id,
            reference: disbursement.payment_reference,
            method: disbursement.method,
            amount: money(disbursement.amount),
            destinationMasked: disbursement.destination_masked,
            status: disbursement.status,
            executedAt: isoDateTime(disbursement.executed_at),
            entryNumber: disbursement.entry_number,
          }
        : null,
      installments,
      accruals,
      receipts: receipts.map((receipt) => ({
        id: receipt.id,
        receiptNumber: receipt.receipt_number,
        amount: money(receipt.gross_amount),
        method: receipt.payment_method,
        medioPago: receipt.medio_pago,
        capital: money(receipt.capital_amount),
        interest: money(receipt.interest_amount),
        penalty: money(receipt.penalty_amount),
        receivedOn: dateOnly(receipt.received_on),
        status: receipt.status,
      })),
    }
  }

  /**
   * Nómina consolidada de cuotas para cobros. Incluye socio, modalidad,
   * cuota/plazo, capital, interés, total a pagar y saldo de capital restante.
   */
  async getNominaCuotas(
    associationId: string,
    query: ListNominaQuery,
    access: { memberId: string | null; canSeeAll: boolean },
  ) {
    if (!access.canSeeAll && !access.memberId) {
      throw new AppError(403, 'FORBIDDEN', 'El usuario no tiene un socio vinculado.')
    }

    if (!access.canSeeAll && query.memberId && query.memberId !== access.memberId) {
      throw new AppError(403, 'FORBIDDEN', 'No puedes consultar cuotas de otro socio.')
    }

    const params: unknown[] = [associationId]
    const clauses = ['member.association_id = $1']

    const memberFilter = access.canSeeAll ? query.memberId : access.memberId
    if (memberFilter) {
      params.push(memberFilter)
      clauses.push(`loan.member_id = $${params.length}`)
    }

    if (query.loanId) {
      params.push(query.loanId)
      clauses.push(`loan.id = $${params.length}`)
    }

    const effectiveStatusSql = `CASE
      WHEN installment.status IN ('paid', 'waived') THEN installment.status::text
      WHEN installment.due_on < CURRENT_DATE THEN 'overdue'
      ELSE installment.status::text
    END`

    if (query.status === 'por_cobrar') {
      clauses.push(`installment.status NOT IN ('paid', 'waived')`)
    } else if (query.status === 'overdue') {
      clauses.push(`installment.status NOT IN ('paid', 'waived')`)
      clauses.push(`installment.due_on < CURRENT_DATE`)
    } else if (query.status === 'paid') {
      clauses.push(`installment.status = 'paid'`)
    }

    const where = clauses.join(' AND ')
    const fromSql = `
      FROM credit.loan_installments installment
      INNER JOIN credit.loans loan ON loan.id = installment.loan_id
      INNER JOIN core.members member ON member.id = loan.member_id
      INNER JOIN core.persons person ON person.id = member.person_id
     WHERE ${where}`

    const totalsRows = await AppDataSource.query<
      Array<{
        total: string
        pending_amount: string
        overdue_count: string
        overdue_amount: string
      }>
    >(
      `SELECT COUNT(*)::text AS total,
              COALESCE(SUM(GREATEST(installment.planned_payment - installment.paid_principal - installment.paid_interest, 0)), 0)::text AS pending_amount,
              COUNT(*) FILTER (WHERE (${effectiveStatusSql}) = 'overdue')::text AS overdue_count,
              COALESCE(SUM(GREATEST(installment.planned_payment - installment.paid_principal - installment.paid_interest, 0))
                FILTER (WHERE (${effectiveStatusSql}) = 'overdue'), 0)::text AS overdue_amount
         ${fromSql}`,
      params,
    )

    const summary = totalsRows[0]
    const total = Number(summary?.total ?? 0)

    const rows = await AppDataSource.query<
      Array<{
        id: string
        loan_id: string
        loan_number: string
        loan_status: string
        modalidad_pago: string
        tasa_interes_aplicada: string
        term_months: number
        principal_outstanding: string
        member_id: string
        member_code: string
        given_names: string
        family_names: string
        installment_no: number
        due_on: string
        opening_principal: string
        planned_principal: string
        planned_interest: string
        planned_payment: string
        paid_principal: string
        paid_interest: string
        status: CreditInstallmentStatus
      }>
    >(
      `SELECT installment.id,
              installment.loan_id,
              loan.loan_number,
              loan.status AS loan_status,
              loan.modalidad_pago,
              loan.tasa_interes_aplicada::text AS tasa_interes_aplicada,
              loan.term_months,
              loan.principal_outstanding::text AS principal_outstanding,
              member.id AS member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              installment.installment_no,
              installment.due_on,
              installment.opening_principal::text AS opening_principal,
              installment.planned_principal::text AS planned_principal,
              installment.planned_interest::text AS planned_interest,
              installment.planned_payment::text AS planned_payment,
              installment.paid_principal::text AS paid_principal,
              installment.paid_interest::text AS paid_interest,
              installment.status
         ${fromSql}
        ORDER BY installment.due_on ASC, loan.loan_number ASC, installment.installment_no ASC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.limit, (query.page - 1) * query.limit],
    )

    const today = todayIso()
    const todayMs = Date.parse(`${today}T00:00:00.000Z`)

    return {
      data: rows.map((row) => {
        const dueOn = dateOnly(row.due_on)
        const daysUntilDue = Math.round(
          (Date.parse(`${dueOn}T00:00:00.000Z`) - todayMs) / 86_400_000,
        )
        const storedStatus = row.status
        const effectiveStatus =
          storedStatus === CreditInstallmentStatus.PAID || storedStatus === CreditInstallmentStatus.WAIVED
            ? storedStatus
            : daysUntilDue < 0
              ? CreditInstallmentStatus.OVERDUE
              : storedStatus
        const openingCents = moneyToCents(row.opening_principal)
        const plannedPrincipalCents = moneyToCents(row.planned_principal)
        const plannedPaymentCents = moneyToCents(row.planned_payment)
        const paidPrincipalCents = moneyToCents(row.paid_principal)
        const paidInterestCents = moneyToCents(row.paid_interest)

        return {
          id: row.id,
          loanId: row.loan_id,
          loanNumber: row.loan_number,
          loanStatus: row.loan_status,
          member: {
            id: row.member_id,
            memberCode: row.member_code,
            name: fullName(row),
          },
          modalidadPago: row.modalidad_pago,
          tasaInteresAplicada: creditRate(row.tasa_interes_aplicada),
          termMonths: Number(row.term_months),
          loanPrincipalOutstanding: money(row.principal_outstanding),
          installmentNo: Number(row.installment_no),
          dueOn,
          daysUntilDue,
          openingPrincipal: money(row.opening_principal),
          plannedPrincipal: money(row.planned_principal),
          plannedInterest: money(row.planned_interest),
          plannedPayment: money(row.planned_payment),
          paidPrincipal: money(row.paid_principal),
          paidInterest: money(row.paid_interest),
          paidPayment: centsToMoney(paidPrincipalCents + paidInterestCents),
          pendingPayment: centsToMoney(
            Math.max(plannedPaymentCents - paidPrincipalCents - paidInterestCents, 0),
          ),
          closingPrincipal: centsToMoney(Math.max(openingCents - plannedPrincipalCents, 0)),
          status: effectiveStatus,
        }
      }),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
        pendingAmount: money(summary?.pending_amount ?? 0),
        overdueCount: Number(summary?.overdue_count ?? 0),
        overdueAmount: money(summary?.overdue_amount ?? 0),
      },
    }
  }

  async getSchedule(associationId: string, loanId: string) {
    const loan = await this.loadLoanRow(AppDataSource.manager, associationId, loanId)
    if (!loan) {
      throw new AppError(404, 'LOAN_NOT_FOUND', 'El préstamo no existe.')
    }

    return {
      loanId: loan.id,
      loanNumber: loan.loan_number,
      scheduleVersion: Number(loan.schedule_version),
      tasaInteresAplicada: creditRate(loan.tasa_interes_aplicada),
      modalidadPago: loan.modalidad_pago,
      termMonths: Number(loan.term_months),
      data: await this.installmentsForLoan(loanId),
    }
  }

  async getAccruals(associationId: string, loanId: string) {
    const loan = await this.loadLoanRow(AppDataSource.manager, associationId, loanId)
    if (!loan) {
      throw new AppError(404, 'LOAN_NOT_FOUND', 'El préstamo no existe.')
    }

    return {
      loanId: loan.id,
      loanNumber: loan.loan_number,
      data: await this.accrualsForLoan(loanId),
    }
  }

  async getLoanReceipts(associationId: string, loanId: string) {
    const loan = await this.loadLoanRow(AppDataSource.manager, associationId, loanId)
    if (!loan) {
      throw new AppError(404, 'LOAN_NOT_FOUND', 'El préstamo no existe.')
    }

    const rows = await AppDataSource.query<
      Array<{
        id: string
        receipt_number: string
        gross_amount: string
        payment_method: string
        medio_pago: string
        capital_amount: string
        interest_amount: string
        penalty_amount: string
        received_on: string
        status: string
        created_at: Date | string
      }>
    >(
      `SELECT DISTINCT receipt.id,
              receipt.receipt_number,
              receipt.gross_amount::text AS gross_amount,
              receipt.payment_method,
              receipt.medio_pago,
              receipt.capital_amount::text AS capital_amount,
              receipt.interest_amount::text AS interest_amount,
              receipt.penalty_amount::text AS penalty_amount,
              receipt.received_on,
              receipt.status,
              receipt.created_at
         FROM finance.payment_receipts receipt
         INNER JOIN finance.payment_allocations allocation ON allocation.receipt_id = receipt.id
         INNER JOIN credit.loan_installments installment ON installment.id = allocation.loan_installment_id
        WHERE installment.loan_id = $1
        ORDER BY receipt.created_at DESC`,
      [loanId],
    )

    return {
      loanId: loan.id,
      loanNumber: loan.loan_number,
      data: rows.map((row) => ({
        id: row.id,
        receiptNumber: row.receipt_number,
        amount: money(row.gross_amount),
        method: row.payment_method,
        medioPago: row.medio_pago,
        capital: money(row.capital_amount),
        interest: money(row.interest_amount),
        penalty: money(row.penalty_amount),
        receivedOn: dateOnly(row.received_on),
        status: row.status,
        createdAt: isoDateTime(row.created_at),
      })),
    }
  }

  async simulateAccruals(
    associationId: string,
    loanId: string,
    input: AccrualSimulationInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const loan = await manager.findOne(Loan, {
        where: { id: loanId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!loan) {
        throw new AppError(404, 'LOAN_NOT_FOUND', 'El préstamo no existe.')
      }

      const memberRows = await manager.query<Array<{ id: string }>>(
        'SELECT id FROM core.members WHERE id = $1 AND association_id = $2',
        [loan.memberId, associationId],
      )

      if (!memberRows[0]) {
        throw new AppError(404, 'LOAN_NOT_FOUND', 'El préstamo no existe en esta organización.')
      }

      const fund = await getFundForUpdate(manager, associationId, 'loan')
      const creditAccounts = await this.ensureCreditAccounts(manager, fund)

      if (!loan.disbursedOn) {
        throw new AppError(409, 'LOAN_NOT_DISBURSED', 'El préstamo aún no ha sido desembolsado.')
      }

      if (input.cutoffDate < loan.disbursedOn) {
        throw new AppError(
          422,
          'INVALID_CUTOFF_DATE',
          'La fecha de corte no puede ser anterior al desembolso.',
        )
      }

      const created = await this.accrueLoan(
        manager,
        loan,
        fund,
        creditAccounts,
        input.cutoffDate,
        context.actorUserId,
      )

      return {
        loanId: loan.id,
        loanNumber: loan.loanNumber,
        cutoffDate: input.cutoffDate,
        created: created.length,
        accruedAmount: centsToMoney(
          created.reduce((sum, item) => sum + item.accruedCents, 0),
        ),
        accruals: created,
      }
    })

    if (result.created > 0) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'credit.interest_accrued',
        entitySchema: 'credit',
        entityTable: 'interest_accruals',
        entityId: result.loanId,
        after: {
          loanNumber: result.loanNumber,
          cutoffDate: result.cutoffDate,
          created: result.created,
          accruedAmount: result.accruedAmount,
        },
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })
    }

    return {
      ...result,
      data: await this.accrualsForLoan(result.loanId),
    }
  }

  async recordLoanPayment(
    associationId: string,
    loanId: string,
    input: LoanPaymentInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ) {
    const key = idempotencyKey ?? input.idempotencyKey ?? null

    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const reservation = await beginIdempotency(manager, {
        associationId,
        actorUserId: context.actorUserId,
        operation: 'credit.loan.payment',
        key,
        request: {
          loanId,
          amount: input.amount,
          method: input.method,
          paidAt: input.paidAt ?? null,
          externalReference: input.externalReference ?? null,
          note: input.note ?? null,
        },
      })

      if (reservation.existingResourceId) {
        return { receiptId: reservation.existingResourceId, created: false, audit: null }
      }

      const fund = await getFundForUpdate(manager, associationId, 'loan')
      const accounts = await getFundAccounts(manager, fund)
      const creditAccounts = await this.ensureCreditAccounts(manager, fund)

      const loan = await manager.findOne(Loan, {
        where: { id: loanId, fundId: fund.id },
        lock: { mode: 'pessimistic_write' },
      })

      if (!loan) {
        throw new AppError(404, 'LOAN_NOT_FOUND', 'El préstamo no existe en el fondo de crédito.')
      }

      if (!OPERATING_LOAN_STATUSES.has(loan.status)) {
        throw new AppError(
          409,
          'LOAN_NOT_PAYABLE',
          `El préstamo no admite pagos en estado ${loan.status}.`,
        )
      }

      const memberRows = await manager.query<Array<{ member_code: string }>>(
        `SELECT member.member_code
           FROM core.members member
          WHERE member.id = $1 AND member.association_id = $2`,
        [loan.memberId, associationId],
      )

      if (!memberRows[0]) {
        throw new AppError(404, 'LOAN_NOT_FOUND', 'El préstamo no existe en esta organización.')
      }

      const paidAt = input.paidAt ?? todayIso()
      await assertPeriodOpen(manager, fund.id, paidAt)

      const paymentCents = moneyToCents(input.amount)
      if (paymentCents <= 0) {
        throw new AppError(422, 'INVALID_PAYMENT_AMOUNT', 'El monto del pago debe ser positivo.')
      }

      // Devenga primero los intereses vencidos hasta la fecha de pago para que
      // la imputación y la contabilidad sean consistentes.
      await this.accrueLoan(
        manager,
        loan,
        fund,
        creditAccounts,
        paidAt,
        context.actorUserId,
      )

      const interestRows = await manager.query<Array<{ balance: string }>>(
        `SELECT COALESCE(SUM(accrued_amount - paid_amount), 0)::text AS balance
           FROM credit.interest_accruals
          WHERE loan_id = $1 AND status <> 'reversed'`,
        [loan.id],
      )
      const interestBeforeCents = moneyToCents(interestRows[0]?.balance)
      const principalBeforeCents = moneyToCents(loan.principalOutstanding)
      const totalDebtCents = interestBeforeCents + principalBeforeCents

      if (paymentCents > totalDebtCents) {
        throw new AppError(
          422,
          'PAYMENT_EXCEEDS_DEBT',
          'El pago supera la deuda pendiente del préstamo.',
          [
            {
              field: 'amount',
              message: `Deuda pendiente: ${centsToMoney(totalDebtCents)}; pago: ${centsToMoney(paymentCents)}.`,
            },
          ],
        )
      }

      let remaining = paymentCents
      let interestApplied = 0
      const allocationDrafts: Array<{
        installmentId: string
        accrualId: string | null
        principalCents: number
        interestCents: number
        appliedCents: number
      }> = []

      const accrualRows = await manager.query<
        Array<{
          id: string
          installment_id: string | null
          due_on: string
          accrued_amount: string
          paid_amount: string
        }>
      >(
        `SELECT id, installment_id, due_on,
                accrued_amount::text AS accrued_amount,
                paid_amount::text AS paid_amount
           FROM credit.interest_accruals
          WHERE loan_id = $1
            AND status <> 'reversed'
            AND paid_amount < accrued_amount
          ORDER BY due_on ASC, created_at ASC
          FOR UPDATE`,
        [loan.id],
      )

      for (const accrual of accrualRows) {
        if (remaining <= 0) break
        if (!accrual.installment_id) continue

        const unpaidCents =
          moneyToCents(accrual.accrued_amount) - moneyToCents(accrual.paid_amount)
        const applied = Math.min(remaining, unpaidCents)
        if (applied <= 0) continue

        const newPaid = moneyToCents(accrual.paid_amount) + applied
        const accruedCents = moneyToCents(accrual.accrued_amount)
        const overdue = dateOnly(accrual.due_on) < paidAt

        await manager.query(
          `UPDATE credit.interest_accruals
              SET paid_amount = $1,
                  status = $2
            WHERE id = $3`,
          [
            centsToMoney(newPaid),
            newPaid >= accruedCents ? 'paid' : overdue ? 'overdue' : 'partial',
            accrual.id,
          ],
        )

        await manager.query(
          `UPDATE credit.loan_installments
              SET paid_interest = paid_interest + $1
            WHERE id = $2`,
          [centsToMoney(applied), accrual.installment_id],
        )

        allocationDrafts.push({
          installmentId: accrual.installment_id,
          accrualId: accrual.id,
          principalCents: 0,
          interestCents: applied,
          appliedCents: applied,
        })

        interestApplied += applied
        remaining -= applied
      }

      let principalApplied = 0

      if (remaining > 0) {
        const pendingInstallments = await manager.query<
          Array<{
            id: string
            planned_principal: string
            paid_principal: string
          }>
        >(
          `SELECT id, planned_principal::text AS planned_principal,
                  paid_principal::text AS paid_principal
             FROM credit.loan_installments
            WHERE loan_id = $1 AND paid_principal < planned_principal
            ORDER BY installment_no ASC
            FOR UPDATE`,
          [loan.id],
        )

        for (const installment of pendingInstallments) {
          if (remaining <= 0) break

          const unpaidCents =
            moneyToCents(installment.planned_principal) -
            moneyToCents(installment.paid_principal)
          const applied = Math.min(remaining, unpaidCents)
          if (applied <= 0) continue

          await manager.query(
            `UPDATE credit.loan_installments
                SET paid_principal = paid_principal + $1
              WHERE id = $2`,
            [centsToMoney(applied), installment.id],
          )

          allocationDrafts.push({
            installmentId: installment.id,
            accrualId: null,
            principalCents: applied,
            interestCents: 0,
            appliedCents: applied,
          })

          principalApplied += applied
          remaining -= applied
        }
      }

      if (remaining > 0) {
        throw new AppError(
          500,
          'PAYMENT_ALLOCATION_FAILED',
          'No se pudo imputar el pago completo a la deuda del préstamo.',
        )
      }

      const principalAfterCents = principalBeforeCents - principalApplied
      const interestAfterCents = interestBeforeCents - interestApplied

      loan.principalOutstanding = centsToMoney(principalAfterCents)
      loan.interestOutstanding = centsToMoney(interestAfterCents)

      const installmentStatuses = await manager.query<
        Array<{
          id: string
          due_on: string
          planned_principal: string
          planned_interest: string
          paid_principal: string
          paid_interest: string
        }>
      >(
        `SELECT id, due_on,
                planned_principal::text AS planned_principal,
                planned_interest::text AS planned_interest,
                paid_principal::text AS paid_principal,
                paid_interest::text AS paid_interest
           FROM credit.loan_installments
          WHERE loan_id = $1
          ORDER BY installment_no ASC`,
        [loan.id],
      )

      let hasOverdueInstallment = false

      for (const installment of installmentStatuses) {
        const paidPrincipal = moneyToCents(installment.paid_principal)
        const paidInterest = moneyToCents(installment.paid_interest)
        const plannedPrincipal = moneyToCents(installment.planned_principal)
        const plannedInterest = moneyToCents(installment.planned_interest)
        const isPaid = paidPrincipal >= plannedPrincipal && paidInterest >= plannedInterest
        const hasPartial = paidPrincipal > 0 || paidInterest > 0
        const isOverdue = !isPaid && dateOnly(installment.due_on) < paidAt

        if (isOverdue) hasOverdueInstallment = true

        const status = isPaid
          ? CreditInstallmentStatus.PAID
          : isOverdue
            ? CreditInstallmentStatus.OVERDUE
            : hasPartial
              ? CreditInstallmentStatus.PARTIAL
              : CreditInstallmentStatus.PENDING

        await manager.query('UPDATE credit.loan_installments SET status = $1 WHERE id = $2', [
          status,
          installment.id,
        ])
      }

      const isSettled = principalAfterCents === 0 && interestAfterCents === 0
      loan.status = isSettled
        ? CreditLoanStatus.SETTLED
        : hasOverdueInstallment
          ? CreditLoanStatus.OVERDUE
          : CreditLoanStatus.ACTIVE
      await manager.save(loan)

      if (isSettled) {
        await manager.query(
          `UPDATE credit.loan_applications
              SET status = $1
            WHERE id = $2`,
          [CreditApplicationStatus.CLOSED, loan.applicationId],
        )
      }

      const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
      const lines = [
        {
          accountId: accounts.cash.id,
          memberId: loan.memberId,
          loanId: loan.id,
          debitCents: paymentCents,
          creditCents: 0,
          note: `Pago de crédito ${loan.loanNumber}`,
        },
      ]

      if (interestApplied > 0) {
        lines.push({
          accountId: creditAccounts.interestReceivableId,
          memberId: loan.memberId,
          loanId: loan.id,
          debitCents: 0,
          creditCents: interestApplied,
          note: `Interés ${loan.loanNumber}`,
        })
      }

      if (principalApplied > 0) {
        lines.push({
          accountId: creditAccounts.receivableId,
          memberId: loan.memberId,
          loanId: loan.id,
          debitCents: 0,
          creditCents: principalApplied,
          note: `Capital ${loan.loanNumber}`,
        })
      }

      const { entry } = await createJournalEntry(manager, {
        fundId: fund.id,
        entryNumber,
        bookedOn: paidAt,
        description: `Pago de crédito ${loan.loanNumber} · ${memberRows[0].member_code}`,
        sourceType: 'loan_payment',
        sourceId: loan.id,
        createdBy: context.actorUserId ?? loan.memberId,
        postedBy: context.actorUserId ?? loan.memberId,
        lines,
      })

      const receiptNumber = await nextReceiptNumber(manager, associationId)
      const receipt = await manager.save(
        manager.create(PaymentReceipt, {
          associationId,
          fundId: fund.id,
          memberId: loan.memberId,
          receiptNumber,
          paymentKind: 'loan_payment',
          grossAmount: centsToMoney(paymentCents),
          paymentMethod: input.method,
          medioPago: medioPagoFor(input.method),
          capitalAmount: centsToMoney(principalApplied),
          interestAmount: centsToMoney(interestApplied),
          penaltyAmount: '0.00',
          externalReference: input.externalReference ?? null,
          receivedOn: paidAt,
          status: FinancePaymentStatus.CONFIRMED,
          receivedBy: context.actorUserId,
          confirmedBy: context.actorUserId,
          confirmedAt: new Date(),
          reversalOfId: null,
          journalEntryId: entry.id,
          idempotencyKeyHmac: key ? hmacHex(key) : null,
        }),
      )

      await manager.query(
        'UPDATE finance.journal_entries SET source_id = $1 WHERE id = $2',
        [receipt.id, entry.id],
      )

      for (const draft of allocationDrafts) {
        await manager.save(
          manager.create(PaymentAllocation, {
            receiptId: receipt.id,
            contributionDueId: null,
            loanInstallmentId: draft.installmentId,
            premiumObligationId: null,
            fineId: null,
            interestAccrualId: draft.accrualId,
            appliedAmount: centsToMoney(draft.appliedCents),
            principalComponent: centsToMoney(draft.principalCents),
            interestComponent: centsToMoney(draft.interestCents),
            penaltyComponent: '0.00',
          }),
        )
      }

      await completeIdempotency(manager, reservation.record, receipt.id, 201)

      return {
        receiptId: receipt.id,
        created: true,
        audit: {
          receiptNumber,
          loanId: loan.id,
          loanNumber: loan.loanNumber,
          memberId: loan.memberId,
          amount: centsToMoney(paymentCents),
          principalApplied: centsToMoney(principalApplied),
          interestApplied: centsToMoney(interestApplied),
          penaltyApplied: '0.00',
          principalOutstanding: loan.principalOutstanding,
          interestOutstanding: loan.interestOutstanding,
          loanStatus: loan.status,
          entryNumber,
          journalEntryId: entry.id,
        },
      }
    })

    if (result.audit) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'credit.loan_payment_recorded',
        entitySchema: 'finance',
        entityTable: 'payment_receipts',
        entityId: result.receiptId,
        after: result.audit,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })

      await notificationsService.createForMember({
        memberId: result.audit.memberId,
        kind: 'credit',
        title: 'Pago de crédito registrado',
        message: `Se registró un pago de ${result.audit.amount} para el préstamo ${result.audit.loanNumber}. Comprobante ${result.audit.receiptNumber}.`,
        relatedEntityType: 'payment_receipt',
        relatedEntityId: result.receiptId,
      })
    }

    return {
      receipt: await this.getReceipt(associationId, result.receiptId),
      created: result.created,
    }
  }

  async getReceipt(associationId: string, receiptId: string) {
    const rows = await AppDataSource.query<ReceiptRow[]>(
      `SELECT receipt.id,
              receipt.receipt_number,
              receipt.payment_kind,
              receipt.gross_amount::text AS gross_amount,
              receipt.payment_method,
              receipt.medio_pago,
              receipt.capital_amount::text AS capital_amount,
              receipt.interest_amount::text AS interest_amount,
              receipt.penalty_amount::text AS penalty_amount,
              receipt.external_reference,
              receipt.received_on,
              receipt.status,
              receipt.created_at,
              receipt.confirmed_at,
              member.id AS member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              fund.code AS fund_code,
              fund.name AS fund_name,
              fund.currency,
              journal.id AS journal_entry_id,
              journal.entry_number,
              journal.booked_on,
              journal.description AS entry_description,
              loan.id AS loan_id,
              loan.loan_number
         FROM finance.payment_receipts receipt
         INNER JOIN core.members member ON member.id = receipt.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN finance.funds fund ON fund.id = receipt.fund_id
         LEFT JOIN finance.journal_entries journal ON journal.id = receipt.journal_entry_id
         LEFT JOIN finance.payment_allocations allocation ON allocation.receipt_id = receipt.id
         LEFT JOIN credit.loan_installments installment ON installment.id = allocation.loan_installment_id
         LEFT JOIN credit.loans loan ON loan.id = installment.loan_id
        WHERE receipt.id = $1 AND receipt.association_id = $2
        LIMIT 1`,
      [receiptId, associationId],
    )

    const row = rows[0]

    if (!row) {
      throw new AppError(404, 'RECEIPT_NOT_FOUND', 'El comprobante no existe en esta organización.')
    }

    const allocations = await AppDataSource.query<
      Array<{
        id: string
        applied_amount: string
        principal_component: string
        interest_component: string
        penalty_component: string
        installment_no: number | null
        due_on: string | null
      }>
    >(
      `SELECT allocation.id,
              allocation.applied_amount::text AS applied_amount,
              allocation.principal_component::text AS principal_component,
              allocation.interest_component::text AS interest_component,
              allocation.penalty_component::text AS penalty_component,
              installment.installment_no,
              installment.due_on
         FROM finance.payment_allocations allocation
         LEFT JOIN credit.loan_installments installment
           ON installment.id = allocation.loan_installment_id
        WHERE allocation.receipt_id = $1
        ORDER BY installment.installment_no ASC, allocation.created_at ASC`,
      [receiptId],
    )

    return {
      id: row.id,
      receiptNumber: row.receipt_number,
      paymentKind: row.payment_kind,
      amount: money(row.gross_amount),
      method: row.payment_method,
      medioPago: row.medio_pago,
      capital: money(row.capital_amount),
      interest: money(row.interest_amount),
      penalty: money(row.penalty_amount),
      externalReference: row.external_reference,
      receivedOn: dateOnly(row.received_on),
      status: row.status,
      confirmedAt: isoDateTime(row.confirmed_at),
      createdAt: isoDateTime(row.created_at),
      member: {
        id: row.member_id,
        memberCode: row.member_code,
        name: fullName(row),
      },
      fund: {
        code: row.fund_code,
        name: row.fund_name,
        currency: row.currency,
      },
      loan: row.loan_id
        ? { id: row.loan_id, loanNumber: row.loan_number }
        : null,
      journalEntry: row.journal_entry_id
        ? {
            id: row.journal_entry_id,
            entryNumber: row.entry_number,
            bookedOn: row.booked_on ? dateOnly(row.booked_on) : null,
            description: row.entry_description,
          }
        : null,
      allocations: allocations.map((allocation) => ({
        id: allocation.id,
        appliedAmount: money(allocation.applied_amount),
        principal: money(allocation.principal_component),
        interest: money(allocation.interest_component),
        penalty: money(allocation.penalty_component),
        installmentNo: allocation.installment_no,
        dueOn: allocation.due_on ? dateOnly(allocation.due_on) : null,
      })),
    }
  }

  /** Resuelve el socio dueño de una solicitud para autorización por objeto. */
  async applicationOwner(applicationId: string, associationId: string): Promise<string> {
    const rows = await AppDataSource.query<Array<{ member_id: string }>>(
      `SELECT application.member_id
         FROM credit.loan_applications application
         INNER JOIN core.members member ON member.id = application.member_id
        WHERE application.id = $1 AND member.association_id = $2`,
      [applicationId, associationId],
    )

    if (!rows[0]) {
      throw new AppError(404, 'CREDIT_APPLICATION_NOT_FOUND', 'La solicitud no existe.')
    }

    return rows[0].member_id
  }

  /** Resuelve el socio dueño de un préstamo para autorización por objeto. */
  async loanOwner(loanId: string, associationId: string): Promise<string> {
    const rows = await AppDataSource.query<Array<{ member_id: string }>>(
      `SELECT loan.member_id
         FROM credit.loans loan
         INNER JOIN core.members member ON member.id = loan.member_id
        WHERE loan.id = $1 AND member.association_id = $2`,
      [loanId, associationId],
    )

    if (!rows[0]) {
      throw new AppError(404, 'LOAN_NOT_FOUND', 'El préstamo no existe.')
    }

    return rows[0].member_id
  }

  /** Resuelve el socio dueño de un comprobante de pago de crédito. */
  async receiptOwner(receiptId: string, associationId: string): Promise<string> {
    const rows = await AppDataSource.query<Array<{ member_id: string }>>(
      `SELECT member_id
         FROM finance.payment_receipts
        WHERE id = $1 AND association_id = $2`,
      [receiptId, associationId],
    )

    if (!rows[0]) {
      throw new AppError(404, 'RECEIPT_NOT_FOUND', 'El comprobante no existe.')
    }

    return rows[0].member_id
  }

  // ------------------------------- Internos -------------------------------

  // ------------------- Prórrogas / justificación de no pago ----------------

  private extensionDto(row: ExtensionRow) {
    return {
      id: row.id,
      loanId: row.loan_id,
      loanNumber: row.loan_number,
      installmentId: row.installment_id,
      installmentNo: Number(row.installment_no),
      dueOn: dateOnly(row.due_on),
      member: {
        id: row.member_id,
        memberCode: row.member_code,
        name: fullName(row),
      },
      reason: row.reason,
      documentFileId: row.document_file_id,
      documentReference: row.document_reference,
      requestedDueOn: row.requested_due_on ? dateOnly(row.requested_due_on) : null,
      status: row.status,
      requestedBy: row.requested_by,
      requestedAt: isoDateTime(row.requested_at),
      reviewedBy: row.reviewed_by,
      reviewedAt: isoDateTime(row.reviewed_at),
      reviewNote: row.review_note,
    }
  }

  private async loadExtensionRow(
    manager: EntityManager,
    associationId: string,
    requestId: string,
    forUpdate = false,
  ): Promise<ExtensionRow | null> {
    const rows = await manager.query<ExtensionRow[]>(
      `SELECT request.id,
              request.loan_id,
              loan.loan_number,
              request.installment_id,
              installment.installment_no,
              installment.due_on::text AS due_on,
              request.member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              request.reason,
              request.document_file_id,
              request.document_reference,
              request.requested_due_on::text AS requested_due_on,
              request.status,
              request.requested_by,
              request.requested_at,
              request.reviewed_by,
              request.reviewed_at,
              request.review_note
         FROM credit.payment_extension_requests request
         INNER JOIN credit.loans loan ON loan.id = request.loan_id
         INNER JOIN credit.loan_installments installment ON installment.id = request.installment_id
         INNER JOIN core.members member ON member.id = request.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE request.id = $1 AND request.association_id = $2
        ${forUpdate ? 'FOR UPDATE OF request' : ''}`,
      [requestId, associationId],
    )
    return rows[0] ?? null
  }

  async listExtensionRequests(
    associationId: string,
    query: ListExtensionRequestsQuery,
    access: { memberId: string | null; canSeeAll: boolean },
  ) {
    if (!access.canSeeAll && !access.memberId) {
      throw new AppError(403, 'FORBIDDEN', 'El usuario no tiene un socio vinculado.')
    }

    const params: unknown[] = [associationId]
    const clauses = ['member.association_id = $1']

    if (!access.canSeeAll) {
      params.push(access.memberId)
      clauses.push(`request.member_id = $${params.length}`)
    }
    if (query.loanId) {
      params.push(query.loanId)
      clauses.push(`request.loan_id = $${params.length}`)
    }
    if (query.installmentId) {
      params.push(query.installmentId)
      clauses.push(`request.installment_id = $${params.length}`)
    }
    if (query.status) {
      params.push(query.status)
      clauses.push(`request.status = $${params.length}`)
    }

    const where = clauses.join(' AND ')
    const countRows = await AppDataSource.query<Array<{ total: string }>>(
      `SELECT COUNT(*)::text AS total
         FROM credit.payment_extension_requests request
         INNER JOIN credit.loans loan ON loan.id = request.loan_id
         INNER JOIN core.members member ON member.id = request.member_id
        WHERE ${where}`,
      params,
    )
    const total = Number(countRows[0]?.total ?? 0)
    const rows = await AppDataSource.query<ExtensionRow[]>(
      `SELECT request.id,
              request.loan_id,
              loan.loan_number,
              request.installment_id,
              installment.installment_no,
              installment.due_on::text AS due_on,
              request.member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              request.reason,
              request.document_file_id,
              request.document_reference,
              request.requested_due_on::text AS requested_due_on,
              request.status,
              request.requested_by,
              request.requested_at,
              request.reviewed_by,
              request.reviewed_at,
              request.review_note
         FROM credit.payment_extension_requests request
         INNER JOIN credit.loans loan ON loan.id = request.loan_id
         INNER JOIN credit.loan_installments installment ON installment.id = request.installment_id
         INNER JOIN core.members member ON member.id = request.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE ${where}
        ORDER BY request.requested_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.limit, (query.page - 1) * query.limit],
    )

    return {
      data: rows.map((row) => this.extensionDto(row)),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    }
  }

  async createExtensionRequest(
    associationId: string,
    loanId: string,
    installmentId: string,
    input: CreateExtensionRequestInput,
    context: AuditContext,
  ) {
    const storedFile = decodeUploadedDocument(
      input,
      `${associationId}/loans/${loanId}/installments/${installmentId}`,
    )

    const result = await AppDataSource.transaction(async (manager) => {
      const loan = await this.loadLoanRow(manager, associationId, loanId)
      if (!loan) {
        throw new AppError(404, 'LOAN_NOT_FOUND', 'El préstamo no existe en esta organización.')
      }
      if (
        loan.status !== CreditLoanStatus.ACTIVE &&
        loan.status !== CreditLoanStatus.OVERDUE
      ) {
        throw new AppError(
          409,
          'LOAN_NOT_OPERATING',
          `No se puede registrar una prórroga para un crédito en estado ${loan.status}.`,
        )
      }

      const installmentRows = await manager.query<
        Array<{ id: string; status: CreditInstallmentStatus; installment_no: number }>
      >(
        `SELECT id, status, installment_no
           FROM credit.loan_installments
          WHERE id = $1 AND loan_id = $2
          FOR UPDATE`,
        [installmentId, loanId],
      )
      const installment = installmentRows[0]
      if (!installment) {
        throw new AppError(404, 'INSTALLMENT_NOT_FOUND', 'La cuota no existe para este crédito.')
      }
      if (
        installment.status === CreditInstallmentStatus.PAID ||
        installment.status === CreditInstallmentStatus.WAIVED
      ) {
        throw new AppError(
          409,
          'INSTALLMENT_NOT_EXTENDABLE',
          `La cuota ${installment.installment_no} ya está ${installment.status} y no admite prórroga.`,
        )
      }

      const pendingRows = await manager.query<Array<{ id: string }>>(
        `SELECT id FROM credit.payment_extension_requests
          WHERE installment_id = $1 AND status = 'pendiente'
          LIMIT 1`,
        [installmentId],
      )
      if (pendingRows[0]) {
        throw new AppError(
          409,
          'EXTENSION_REQUEST_PENDING_EXISTS',
          'La cuota ya tiene una solicitud de prórroga pendiente de revisión.',
        )
      }

      const fileId = storedFile
        ? await persistUploadedFile(manager, {
            associationId,
            memberId: loan.member_id,
            uploadedBy: context.actorUserId!,
            file: storedFile,
          })
        : null

      const request = await manager.save(
        manager.create(PaymentExtensionRequest, {
          associationId,
          loanId,
          installmentId,
          memberId: loan.member_id,
          reason: input.reason.trim(),
          documentFileId: fileId,
          documentReference: input.documentReference?.trim() || null,
          requestedDueOn: input.requestedDueOn ?? null,
          status: 'pendiente',
          requestedBy: context.actorUserId,
          reviewedBy: null,
          reviewedAt: null,
          reviewNote: null,
        }),
      )

      return { requestId: request.id }
    })

    const created = await this.loadExtensionRow(
      AppDataSource.manager,
      associationId,
      result.requestId,
    )
    const dto = this.extensionDto(created!)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.extension_requested',
      entitySchema: 'credit',
      entityTable: 'payment_extension_requests',
      entityId: dto.id,
      after: {
        loanId: dto.loanId,
        installmentId: dto.installmentId,
        installmentNo: dto.installmentNo,
        status: dto.status,
        requestedDueOn: dto.requestedDueOn,
      },
      reason: dto.reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return dto
  }

  async reviewExtensionRequest(
    associationId: string,
    requestId: string,
    input: ReviewExtensionRequestInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      const before = await this.loadExtensionRow(manager, associationId, requestId, true)
      if (!before) {
        throw new AppError(404, 'EXTENSION_REQUEST_NOT_FOUND', 'La solicitud de prórroga no existe.')
      }
      if (before.status !== 'pendiente') {
        throw new AppError(
          409,
          'EXTENSION_REQUEST_ALREADY_REVIEWED',
          `La solicitud de prórroga ya fue revisada (estado: ${before.status}).`,
        )
      }

      const nextStatus = input.decision === 'approve' ? 'aprobada' : 'rechazada'
      await manager.query(
        `UPDATE credit.payment_extension_requests
            SET status = $1,
                reviewed_by = $2,
                reviewed_at = now(),
                review_note = $3
          WHERE id = $4`,
        [nextStatus, context.actorUserId, input.note.trim(), requestId],
      )

      return { beforeStatus: before.status, nextStatus }
    })

    const after = this.extensionDto(
      (await this.loadExtensionRow(AppDataSource.manager, associationId, requestId))!,
    )

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'credit.extension_reviewed',
      entitySchema: 'credit',
      entityTable: 'payment_extension_requests',
      entityId: requestId,
      before: { status: result.beforeStatus },
      after: { status: result.nextStatus },
      reason: input.note,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  private async loadMember(
    manager: EntityManager,
    associationId: string,
    memberId: string,
  ): Promise<MemberRow> {
    const rows = await manager.query<MemberRow[]>(
      `SELECT member.id,
              member.member_code,
              member.association_id,
              member.status,
              member.joined_on,
              person.given_names,
              person.family_names
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE member.id = $1 AND member.association_id = $2`,
      [memberId, associationId],
    )

    const member = rows[0]

    if (!member) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    return member
  }

  private async loadPolicyRow(
    manager: EntityManager,
    policyId: string,
    associationId: string,
  ): Promise<PolicyRow | null> {
    const rows = await manager.query<PolicyRow[]>(
      `SELECT version.*,
              product.code AS product_code,
              product.name AS product_name,
              product.description AS product_description,
              product.active AS product_active
         FROM credit.credit_policy_versions version
         INNER JOIN credit.credit_products product ON product.id = version.product_id
        WHERE version.id = $1 AND product.association_id = $2`,
      [policyId, associationId],
    )

    return rows[0] ?? null
  }

  private async loadApplicationRow(
    manager: EntityManager,
    associationId: string,
    applicationId: string,
    forUpdate = false,
  ): Promise<ApplicationRow | null> {
    const rows = await manager.query<ApplicationRow[]>(
      `SELECT application.*,
              member.member_code,
              person.given_names,
              person.family_names,
              member.status AS member_status,
              product.id AS product_id,
              product.code AS product_code,
              product.name AS product_name
         FROM credit.loan_applications application
         INNER JOIN core.members member ON member.id = application.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN credit.credit_policy_versions policy ON policy.id = application.policy_version_id
         INNER JOIN credit.credit_products product ON product.id = policy.product_id
        WHERE application.id = $1 AND member.association_id = $2
        ${forUpdate ? 'FOR UPDATE OF application' : ''}`,
      [applicationId, associationId],
    )

    return rows[0] ?? null
  }

  private async loadLoanRow(
    manager: EntityManager,
    associationId: string,
    loanId: string,
  ): Promise<LoanRow | null> {
    const rows = await manager.query<LoanRow[]>(
      `SELECT loan.*,
              member.member_code,
              person.given_names,
              person.family_names,
              fund.code AS fund_code,
              fund.name AS fund_name
         FROM credit.loans loan
         INNER JOIN core.members member ON member.id = loan.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN finance.funds fund ON fund.id = loan.fund_id
        WHERE loan.id = $1 AND member.association_id = $2`,
      [loanId, associationId],
    )

    return rows[0] ?? null
  }

  private applicationListItem(row: ApplicationRow) {
    return {
      id: row.id,
      applicationCode: row.application_code,
      member: {
        id: row.member_id,
        memberCode: row.member_code,
        name: fullName(row),
        status: row.member_status,
      },
      policyVersionId: row.policy_version_id,
      product: {
        id: row.product_id,
        code: row.product_code,
        name: row.product_name,
      },
      amountRequested: money(row.amount_requested),
      termMonths: Number(row.term_months),
      purpose: row.purpose,
      monthlyIncome: amountValue(row.income_monthly),
      monthlyExpenses: amountValue(row.expenses_monthly),
      monthlyDebts: amountValue(row.debts_monthly),
      status: row.status,
      modalidadPago: row.modalidad_pago,
      recommendedAmount: amountValue(row.recommended_amount),
      eligibleMaximumSnapshot: amountValue(row.eligible_maximum_snapshot),
      version: Number(row.version),
      createdAt: isoDateTime(row.created_at),
    }
  }

  private loanListItem(row: LoanRow) {
    return {
      id: row.id,
      loanNumber: row.loan_number,
      applicationId: row.application_id,
      member: {
        id: row.member_id,
        memberCode: row.member_code,
        name: fullName(row),
      },
      fund: {
        id: row.fund_id,
        code: row.fund_code,
        name: row.fund_name,
      },
      principalOriginal: money(row.principal_original),
      principalOutstanding: money(row.principal_outstanding),
      interestOutstanding: money(row.interest_outstanding),
      totalOutstanding: centsToMoney(
        moneyToCents(row.principal_outstanding) + moneyToCents(row.interest_outstanding),
      ),
      interestRatePercent: row.interest_rate_percent,
      tasaInteresAplicada: creditRate(row.tasa_interes_aplicada),
      ratePeriod: row.rate_period,
      rateConvention: row.rate_convention,
      amortizationMethod: row.amortization_method,
      paymentFrequencyMonths: Number(row.payment_frequency_months),
      termMonths: Number(row.term_months),
      status: row.status,
      modalidadPago: row.modalidad_pago,
      disbursedOn: row.disbursed_on ? dateOnly(row.disbursed_on) : null,
      createdAt: isoDateTime(row.created_at),
    }
  }

  private async installmentsForLoan(loanId: string) {
    const rows = await AppDataSource.query<InstallmentRow[]>(
      `SELECT installment.id,
              installment.loan_id,
              installment.schedule_version,
              installment.installment_no,
              installment.due_on,
              installment.opening_principal::text AS opening_principal,
              installment.planned_principal::text AS planned_principal,
              installment.planned_interest::text AS planned_interest,
              installment.planned_payment::text AS planned_payment,
              installment.paid_principal::text AS paid_principal,
              installment.paid_interest::text AS paid_interest,
              installment.status,
              extension.id AS extension_id,
              extension.status AS extension_status,
              extension.reason AS extension_reason,
              extension.requested_due_on AS extension_requested_due_on,
              extension.review_note AS extension_review_note,
              extension.requested_at AS extension_requested_at,
              extension.reviewed_at AS extension_reviewed_at
         FROM credit.loan_installments installment
         LEFT JOIN LATERAL (
           SELECT request.id,
                  request.status,
                  request.reason,
                  request.requested_due_on::text AS requested_due_on,
                  request.review_note,
                  request.requested_at,
                  request.reviewed_at
             FROM credit.payment_extension_requests request
            WHERE request.installment_id = installment.id
            ORDER BY request.requested_at DESC
            LIMIT 1
         ) extension ON true
        WHERE installment.loan_id = $1
        ORDER BY installment.installment_no ASC`,
      [loanId],
    )

    const today = todayIso()
    const todayMs = Date.parse(`${today}T00:00:00.000Z`)
    return rows.map((row) => {
      const dueOn = dateOnly(row.due_on)
      const daysUntilDue = Math.round(
        (Date.parse(`${dueOn}T00:00:00.000Z`) - todayMs) / 86_400_000,
      )
      const effectiveStatus =
        row.status === CreditInstallmentStatus.PAID ||
        row.status === CreditInstallmentStatus.WAIVED
          ? row.status
          : daysUntilDue < 0
            ? CreditInstallmentStatus.OVERDUE
            : row.status
      return {
        id: row.id,
        scheduleVersion: Number(row.schedule_version),
        installmentNo: Number(row.installment_no),
        dueOn,
        openingPrincipal: money(row.opening_principal),
        plannedPrincipal: money(row.planned_principal),
        plannedInterest: money(row.planned_interest),
        plannedPayment: money(row.planned_payment),
        paidPrincipal: money(row.paid_principal),
        paidInterest: money(row.paid_interest),
        paidPayment: centsToMoney(
          moneyToCents(row.paid_principal) + moneyToCents(row.paid_interest),
        ),
        pendingPayment: centsToMoney(
          Math.max(
            moneyToCents(row.planned_payment) -
              moneyToCents(row.paid_principal) -
              moneyToCents(row.paid_interest),
            0,
          ),
        ),
        closingPrincipal: centsToMoney(
          Math.max(
            moneyToCents(row.opening_principal) - moneyToCents(row.planned_principal),
            0,
          ),
        ),
        status: effectiveStatus,
        daysUntilDue,
        extensionRequest: row.extension_id
          ? {
              id: row.extension_id,
              status: row.extension_status,
              reason: row.extension_reason,
              requestedDueOn: row.extension_requested_due_on
                ? dateOnly(row.extension_requested_due_on)
                : null,
              reviewNote: row.extension_review_note,
              requestedAt: isoDateTime(row.extension_requested_at),
              reviewedAt: isoDateTime(row.extension_reviewed_at),
            }
          : null,
      }
    })
  }

  private async accrualsForLoan(loanId: string) {
    const rows = await AppDataSource.query<AccrualRow[]>(
      `SELECT accrual.id,
              accrual.loan_id,
              accrual.installment_id,
              accrual.accrual_kind,
              accrual.period_start,
              accrual.period_end,
              accrual.due_on,
              accrual.opening_principal::text AS opening_principal,
              accrual.rate_applied_percent::text AS rate_applied_percent,
              accrual.accrued_amount::text AS accrued_amount,
              accrual.paid_amount::text AS paid_amount,
              accrual.status,
              accrual.posted_entry_id,
              journal.entry_number
         FROM credit.interest_accruals accrual
         LEFT JOIN finance.journal_entries journal ON journal.id = accrual.posted_entry_id
        WHERE accrual.loan_id = $1
        ORDER BY accrual.due_on ASC, accrual.created_at ASC`,
      [loanId],
    )

    return rows.map((row) => ({
      id: row.id,
      installmentId: row.installment_id,
      accrualKind: row.accrual_kind,
      periodStart: dateOnly(row.period_start),
      periodEnd: dateOnly(row.period_end),
      dueOn: dateOnly(row.due_on),
      openingPrincipal: money(row.opening_principal),
      rateAppliedPercent: row.rate_applied_percent,
      accruedAmount: money(row.accrued_amount),
      paidAmount: money(row.paid_amount),
      pendingAmount: centsToMoney(
        moneyToCents(row.accrued_amount) - moneyToCents(row.paid_amount),
      ),
      status: row.status,
      postedEntry: row.posted_entry_id
        ? { id: row.posted_entry_id, entryNumber: row.entry_number }
        : null,
    }))
  }

  private async ensureCreditAccounts(manager: EntityManager, fund: { id: string }) {
    const rows = await manager.query<Array<{ id: string; code: string }>>(
      `SELECT id, code
         FROM finance.ledger_accounts
        WHERE fund_id = $1
          AND code = ANY($2::varchar[])`,
      [fund.id, [CREDIT_ACCOUNT_CODES.receivable, CREDIT_ACCOUNT_CODES.interestReceivable]],
    )

    const byCode = new Map(rows.map((row) => [row.code, row.id]))

    const definitions = [
      {
        code: CREDIT_ACCOUNT_CODES.receivable,
        name: 'Cartera de Crédito',
      },
      {
        code: CREDIT_ACCOUNT_CODES.interestReceivable,
        name: 'Intereses por Cobrar de Crédito',
      },
    ]

    for (const definition of definitions) {
      if (byCode.has(definition.code)) continue

      const inserted = await manager.query<Array<{ id: string }>>(
        `INSERT INTO finance.ledger_accounts
           (fund_id, parent_account_id, code, name, account_class, normal_side, active)
         VALUES ($1, NULL, $2, $3, 'asset', 'debit', true)
         RETURNING id`,
        [fund.id, definition.code, definition.name],
      )

      byCode.set(definition.code, inserted[0]!.id)
    }

    return {
      receivableId: byCode.get(CREDIT_ACCOUNT_CODES.receivable)!,
      interestReceivableId: byCode.get(CREDIT_ACCOUNT_CODES.interestReceivable)!,
    }
  }

  private async accrueLoan(
    manager: EntityManager,
    loan: Loan,
    fund: { id: string; code: string },
    creditAccounts: { receivableId: string; interestReceivableId: string },
    cutoffDate: string,
    actorUserId: string | null,
  ): Promise<
    Array<{
      id: string
      installmentNo: number
      dueOn: string
      accruedCents: number
      status: string
      entryNumber: string | null
    }>
  > {
    if (!loan.disbursedOn) return []

    const existingRows = await manager.query<Array<{ installment_id: string | null }>>(
      `SELECT installment_id
         FROM credit.interest_accruals
        WHERE loan_id = $1 AND accrual_kind = 'ordinary'`,
      [loan.id],
    )
    const existing = new Set(
      existingRows.map((row) => row.installment_id).filter((id): id is string => Boolean(id)),
    )

    const installments = await manager.query<
      Array<{
        id: string
        installment_no: number
        due_on: string
        opening_principal: string
        planned_interest: string
      }>
    >(
      `SELECT id, installment_no, due_on,
              opening_principal::text AS opening_principal,
              planned_interest::text AS planned_interest
         FROM credit.loan_installments
        WHERE loan_id = $1
        ORDER BY installment_no ASC`,
      [loan.id],
    )

    const incomeRows = await manager.query<Array<{ id: string }>>(
      `SELECT id FROM finance.ledger_accounts
        WHERE fund_id = $1 AND code = 'LOAN-INCOME' AND active = true
        LIMIT 1`,
      [fund.id],
    )
    const incomeAccountId = incomeRows[0]?.id

    if (!incomeAccountId) {
      throw new AppError(
        500,
        'FUND_NOT_CONFIGURED',
        'El fondo de crédito no tiene la cuenta de ingresos por interés.',
      )
    }

    const created: Array<{
      id: string
      installmentNo: number
      dueOn: string
      accruedCents: number
      status: string
      entryNumber: string | null
    }> = []

    let previousDue: string | null = null

    for (const installment of installments) {
      const dueOn = dateOnly(installment.due_on)
      const periodStart = previousDue
        ? addDaysIso(previousDue, 1)
        : dateOnly(loan.disbursedOn)

      previousDue = dueOn

      if (dueOn > cutoffDate || existing.has(installment.id)) continue

      const interestCents = moneyToCents(installment.planned_interest)
      const status = dueOn < cutoffDate ? 'overdue' : 'pending'

      const accrual = await manager.save(
        manager.create(InterestAccrual, {
          loanId: loan.id,
          installmentId: installment.id,
          accrualKind: 'ordinary',
          periodStart,
          periodEnd: dueOn,
          dueOn,
          openingPrincipal: money(installment.opening_principal),
          rateAppliedPercent: creditRate(loan.tasaInteresAplicada ?? loan.interestRatePercent),
          accruedAmount: centsToMoney(interestCents),
          paidAmount: '0.00',
          status,
          postedEntryId: null,
          reversedById: null,
        }),
      )

      let entryNumber: string | null = null

      if (interestCents > 0) {
        entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
        const { entry } = await createJournalEntry(manager, {
          fundId: fund.id,
          entryNumber,
          bookedOn: cutoffDate,
          description: `Devengo de interés cuota ${installment.installment_no} · ${loan.loanNumber}`,
          sourceType: 'interest_accrual',
          sourceId: accrual.id,
          createdBy: actorUserId ?? loan.memberId,
          postedBy: actorUserId ?? loan.memberId,
          lines: [
            {
              accountId: creditAccounts.interestReceivableId,
              memberId: loan.memberId,
              loanId: loan.id,
              debitCents: interestCents,
              creditCents: 0,
              note: `Interés devengado ${loan.loanNumber}`,
            },
            {
              accountId: incomeAccountId,
              memberId: loan.memberId,
              loanId: loan.id,
              debitCents: 0,
              creditCents: interestCents,
              note: `Ingreso por interés ${loan.loanNumber}`,
            },
          ],
        })

        accrual.postedEntryId = entry.id
        await manager.save(accrual)
      }

      created.push({
        id: accrual.id,
        installmentNo: Number(installment.installment_no),
        dueOn,
        accruedCents: interestCents,
        status,
        entryNumber,
      })
    }

    if (created.length > 0) {
      const totalCents = created.reduce((sum, item) => sum + item.accruedCents, 0)
      loan.interestOutstanding = centsToMoney(
        moneyToCents(loan.interestOutstanding) + totalCents,
      )

      if (loan.status === CreditLoanStatus.ACTIVE && created.some((item) => item.status === 'overdue')) {
        loan.status = CreditLoanStatus.OVERDUE
      }

      await manager.save(loan)
    }

    return created
  }

  private validateApplicationAgainstPolicy(
    policy: PolicyRow,
    amount: string,
    termMonths: number,
    guarantorPersonId?: string,
  ): void {
    if (!policy.product_active) {
      throw new AppError(
        409,
        'CREDIT_POLICY_INACTIVE',
        'La política de crédito está inactiva.',
      )
    }

    const amountCents = moneyToCents(amount)
    const minCents = moneyToCents(policy.min_amount)
    const maxCents = policy.max_amount === null ? null : moneyToCents(policy.max_amount)

    if (amountCents < minCents || (maxCents !== null && amountCents > maxCents)) {
      throw new AppError(
        422,
        'AMOUNT_OUT_OF_POLICY_RANGE',
        maxCents === null
          ? `El monto debe ser al menos ${money(policy.min_amount)} (sin tope máximo).`
          : `El monto debe estar entre ${money(policy.min_amount)} y ${money(policy.max_amount)}.`,
        [{ field: 'amount', message: `Recibido: ${money(amount)}.` }],
      )
    }

    if (termMonths < policy.min_term_months || termMonths > policy.max_term_months) {
      throw new AppError(
        422,
        'TERM_OUT_OF_POLICY_RANGE',
        `El plazo debe estar entre ${policy.min_term_months} y ${policy.max_term_months} meses.`,
        [{ field: 'termMonths', message: `Recibido: ${termMonths}.` }],
      )
    }

    const terms = allowedTerms(policy)
    if (terms && !terms.includes(termMonths)) {
      throw new AppError(
        422,
        'TERM_NOT_ALLOWED',
        `El plazo ${termMonths} no está entre los plazos permitidos por la política.`,
        [{ field: 'termMonths', message: `Permitidos: ${terms.join(', ')}.` }],
      )
    }

    if (termMonths % policy.payment_frequency_months !== 0) {
      throw new AppError(
        422,
        'TERM_NOT_ALIGNED_WITH_FREQUENCY',
        `El plazo debe ser divisible entre la frecuencia de pago (${policy.payment_frequency_months} meses).`,
        [{ field: 'termMonths', message: `Recibido: ${termMonths}.` }],
      )
    }

    if (policy.require_guarantor && !guarantorPersonId) {
      throw new AppError(
        422,
        'GUARANTOR_REQUIRED',
        'La política exige un garante para esta solicitud.',
        [{ field: 'guarantorPersonId', message: 'Requerido.' }],
      )
    }
  }

  private mergedPolicyFields(current: PolicyRow, input: UpdatePolicyInput) {
    return {
      code: input.code ?? current.product_code,
      name: input.name ?? current.product_name,
      description:
        input.description !== undefined ? input.description : current.product_description ?? undefined,
      active: input.active ?? current.product_active,
      effectiveFrom: input.effectiveFrom,
      minMembershipMonths: input.minMembershipMonths ?? current.min_membership_months,
      minContributionMonths: input.minContributionMonths ?? current.min_contribution_months,
      contributionLookbackMonths:
        input.contributionLookbackMonths ?? current.contribution_lookback_months,
      maxPendingContributionPeriods:
        input.maxPendingContributionPeriods ?? current.max_pending_contribution_periods,
      maxMissedContributionPeriods:
        input.maxMissedContributionPeriods ?? current.max_missed_contribution_periods,
      maxActiveLoans: input.maxActiveLoans ?? current.max_active_loans,
      minAmount: input.minAmount ?? money(current.min_amount),
      maxAmount:
        input.maxAmount !== undefined
          ? input.maxAmount === null
            ? null
            : money(input.maxAmount)
          : current.max_amount === null
            ? null
            : money(current.max_amount),
      modalidadPago: input.modalidadPago ?? current.modalidad_pago,
      minTermMonths: input.minTermMonths ?? current.min_term_months,
      maxTermMonths: input.maxTermMonths ?? current.max_term_months,
      allowedTermMonths:
        input.allowedTermMonths !== undefined
          ? input.allowedTermMonths
          : Array.isArray(current.allowed_term_months)
            ? current.allowed_term_months
                .map((value) => Number(value))
                .filter((value) => Number.isInteger(value) && value > 0)
            : null,
      interestRatePercent:
        input.interestRatePercent ?? current.interest_rate_percent,
      interestRatePeriod: input.interestRatePeriod ?? current.interest_rate_period,
      rateConvention: input.rateConvention ?? current.rate_convention,
      amortizationMethod: input.amortizationMethod ?? current.amortization_method,
      paymentFrequencyMonths:
        input.paymentFrequencyMonths ?? current.payment_frequency_months,
      limitBySavings: input.limitBySavings ?? current.limit_by_savings,
      savingsMultiplier:
        input.savingsMultiplier !== undefined
          ? input.savingsMultiplier
          : current.savings_multiplier,
      limitByPaymentCapacity:
        input.limitByPaymentCapacity ?? current.limit_by_payment_capacity,
      paymentCapacityRatio:
        input.paymentCapacityRatio ?? current.payment_capacity_ratio,
      limitByHistory: input.limitByHistory ?? current.limit_by_history,
      firstCreditLimitRatio:
        input.firstCreditLimitRatio ?? current.first_credit_limit_ratio,
      lateHistoryLimitRatio:
        input.lateHistoryLimitRatio ?? current.late_history_limit_ratio,
      requireGuarantor: input.requireGuarantor ?? current.require_guarantor,
      allowPrepayment: input.allowPrepayment ?? current.allow_prepayment,
      blockIfLoanOverdue: input.blockIfLoanOverdue ?? current.block_if_loan_overdue,
      requiresSeparateApproval:
        input.requiresSeparateApproval ?? current.requires_separate_approval,
    }
  }

  private async insertPolicyVersion(
    manager: EntityManager,
    input: {
      productId: string
      version: number
      effectiveFrom: string
      effectiveTo: string | null
      fields: {
        minMembershipMonths: number
        minContributionMonths: number
        contributionLookbackMonths: number
        maxPendingContributionPeriods: number
        maxMissedContributionPeriods: number
        maxActiveLoans: number
        minAmount: string
        maxAmount: string | null
        modalidadPago: string
        minTermMonths: number
        maxTermMonths: number
        allowedTermMonths?: number[] | null
        interestRatePercent: string
        interestRatePeriod: string
        rateConvention: string
        amortizationMethod: string
        paymentFrequencyMonths: number
        limitBySavings: boolean
        savingsMultiplier?: string | null
        limitByPaymentCapacity: boolean
        paymentCapacityRatio: string
        limitByHistory: boolean
        firstCreditLimitRatio: string
        lateHistoryLimitRatio: string
        requireGuarantor: boolean
        allowPrepayment: boolean
        blockIfLoanOverdue: boolean
        requiresSeparateApproval: boolean
      }
      createdBy: string | null
    },
  ): Promise<string> {
    const rows = await manager.query<Array<{ id: string }>>(
      `INSERT INTO credit.credit_policy_versions
         (product_id, version, effective_from, effective_to,
          min_membership_months, min_contribution_months, contribution_lookback_months,
          max_pending_contribution_periods, max_missed_contribution_periods, max_active_loans,
          min_amount, max_amount, modalidad_pago, min_term_months, max_term_months,
          allowed_term_months, interest_rate_percent, interest_rate_period, rate_convention,
          amortization_method, payment_frequency_months, limit_by_savings, savings_multiplier,
          limit_by_payment_capacity, payment_capacity_ratio, limit_by_history,
          first_credit_limit_ratio, late_history_limit_ratio, require_guarantor,
          allow_prepayment, block_if_loan_overdue, requires_separate_approval, created_by)
       VALUES ($1, $2, $3, $4,
               $5, $6, $7, $8, $9, $10,
               $11, $12, $13, $14, $15, $16::jsonb,
               $17, $18, $19, $20, $21,
               $22, $23, $24, $25, $26,
               $27, $28, $29, $30, $31, $32, $33)
       RETURNING id`,
      [
        input.productId,
        input.version,
        input.effectiveFrom,
        input.effectiveTo,
        input.fields.minMembershipMonths,
        input.fields.minContributionMonths,
        input.fields.contributionLookbackMonths,
        input.fields.maxPendingContributionPeriods,
        input.fields.maxMissedContributionPeriods,
        input.fields.maxActiveLoans,
        money(input.fields.minAmount),
        input.fields.maxAmount === null ? null : money(input.fields.maxAmount),
        input.fields.modalidadPago,
        input.fields.minTermMonths,
        input.fields.maxTermMonths,
        input.fields.allowedTermMonths === undefined || input.fields.allowedTermMonths === null
          ? null
          : JSON.stringify(input.fields.allowedTermMonths),
        input.fields.interestRatePercent,
        input.fields.interestRatePeriod,
        input.fields.rateConvention,
        input.fields.amortizationMethod,
        input.fields.paymentFrequencyMonths,
        input.fields.limitBySavings,
        input.fields.savingsMultiplier ?? null,
        input.fields.limitByPaymentCapacity,
        input.fields.paymentCapacityRatio,
        input.fields.limitByHistory,
        input.fields.firstCreditLimitRatio,
        input.fields.lateHistoryLimitRatio,
        input.fields.requireGuarantor,
        input.fields.allowPrepayment,
        input.fields.blockIfLoanOverdue,
        input.fields.requiresSeparateApproval,
        input.createdBy,
      ],
    )

    return rows[0]!.id
  }

  private async nextApplicationCode(manager: EntityManager): Promise<string> {
    const rows = await manager.query<Array<{ sequence: number }>>(
      `SELECT COALESCE(MAX((substring(application_code from '([0-9]+)$'))::int), 0) AS sequence
         FROM credit.loan_applications`,
    )
    const next = Number(rows[0]?.sequence ?? 0) + 1
    return `SOL-CR-${String(next).padStart(3, '0')}`
  }

  private async nextLoanNumber(manager: EntityManager): Promise<string> {
    const rows = await manager.query<Array<{ sequence: number }>>(
      `SELECT COALESCE(MAX((substring(loan_number from '([0-9]+)$'))::int), 0) AS sequence
         FROM credit.loans`,
    )
    const next = Number(rows[0]?.sequence ?? 0) + 1
    return `CR-${String(next).padStart(3, '0')}`
  }

  private async recordStatusEvent(
    manager: EntityManager,
    input: {
      applicationId: string
      fromStatus: CreditApplicationStatus | null
      toStatus: CreditApplicationStatus
      action: string
      actorUserId: string
      actorRole?: string | null
      publicNote?: string | null
      privateNote?: string | null
    },
  ): Promise<void> {
    await manager.save(
      manager.create(ApplicationStatusEvent, {
        applicationId: input.applicationId,
        fromStatus: input.fromStatus,
        toStatus: input.toStatus,
        action: input.action,
        actorUserId: input.actorUserId,
        actorRole: input.actorRole ?? null,
        publicNote: input.publicNote ?? null,
        privateNote: input.privateNote ?? null,
        occurredAt: new Date(),
      }),
    )
  }
}

export const creditService = new CreditService()
export type { EligibilityResult }
