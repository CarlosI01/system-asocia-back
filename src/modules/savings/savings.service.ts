import type { EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  ContributionDue,
  ContributionPlan,
  Member,
  MemberSavingsAccount,
  PaymentAllocation,
  PaymentReceipt,
  SavingsEntry,
} from '../../entities'
import {
  CoreMemberStatus,
  FinancePaymentStatus,
  SavingsDueStatus,
} from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { hmacHex } from '../../utils/crypto'
import { auditService } from '../audit/audit.service'
import type { AuditContext } from '../audit/audit.context'
import { adminExpenseService } from '../admin-expenses/admin-expenses.service'
import { configurationService } from '../configuration/configuration.service'
import { notificationsService } from '../notifications/notifications.dispatch'
import {
  assertPeriodOpen,
  beginIdempotency,
  cashBalance,
  completeIdempotency,
  createJournalEntry,
  defaultBookedOn,
  getFundAccounts,
  getFundForUpdate,
  lockAssociation,
  memberBalanceForType,
  memberFundBalances,
  memberLoanExposureBreakdown,
  nextEntryNumber,
  nextReceiptNumber,
} from '../finance/ledger.service'
import {
  centsToMoney,
  currentPeriod,
  INTERNAL_CREDIT_METHOD,
  medioPagoFor,
  moneyToCents,
  periodBounds,
  todayIso,
} from '../finance/finance.constants'
import {
  SAVINGS_ACCOUNT_LABELS,
  SAVINGS_ACCOUNT_TYPES,
  type SavingsAccountType,
} from './savings.constants'
import type {
  CreateContributionInput,
  CreateVoluntaryDepositInput,
  CreateVoluntaryWithdrawalInput,
  ListObligationsQuery,
  ReverseContributionInput,
  StatementQuery,
  VoluntaryWithdrawalType,
} from './savings.schema'

type MemberRow = {
  id: string
  member_code: string
  given_names: string
  family_names: string
  status: CoreMemberStatus
  joined_on: string
}

type DueRow = {
  id: string
  member_id: string
  member_code: string
  given_names: string
  family_names: string
  period_key: string
  due_on: string
  expected_amount: string
  paid_amount: string
  pending_amount: string
  status: SavingsDueStatus
  version: number
}

type DueSummaryRow = {
  expected: string
  paid: string
  pending: string
  total: string
  pending_count: string
  overdue_count: string
  paid_count: string
}

type BalanceRow = { balance: string }

type SavingsTotalsRow = {
  credits: string
  debits: string
  entries: string
}

type AccountRow = {
  id: string
  plan_id: string | null
  account_type: SavingsAccountType
  opened_on: string
  closed_on: string | null
  status: string
  plan_code: string | null
}

type PlanRow = {
  id: string
  code: string
  amount: string
  due_day: number
  grace_days: number
  effective_from: string
  effective_to: string | null
  refundable: boolean
  status: string
}

type StatementRow = {
  id: string
  movement_type: string
  account_type: SavingsAccountType
  signed_amount: string
  value_date: string
  recognized_at: Date | string
  note: string | null
  journal_entry_id: string | null
  entry_number: string | null
  booked_on: string | null
  description: string | null
  source_type: string | null
  entry_status: string | null
  receipt_id: string | null
  receipt_number: string | null
  receipt_status: string | null
  receipt_gross_amount: string | null
  receipt_admin_fee_amount: string | null
  running_balance: string
}

type StatementSummaryRow = {
  opening_balance: string
  credits: string
  debits: string
  closing_balance: string
  total: string
  deposits_count: string
  deposits_amount: string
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
  admin_fee_amount: string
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
  journal_status: string | null
  allocation_id: string | null
  applied_amount: string | null
  due_id: string | null
  period_key: string | null
  expected_amount: string | null
  due_paid_amount: string | null
  due_status: SavingsDueStatus | null
  savings_entry_id: string | null
  signed_amount: string | null
  savings_entry_note: string | null
  received_by: string | null
  confirmed_by: string | null
  actor_username: string | null
  actor_given_names: string | null
  actor_family_names: string | null
}

export type ObligationItem = {
  id: string
  memberId: string
  memberCode: string
  memberName: string
  period: string
  dueOn: string
  expectedAmount: string
  paidAmount: string
  pendingAmount: string
  status: SavingsDueStatus
  version: number
}

export type ObligationListResult = {
  data: ObligationItem[]
  meta: { page: number; limit: number; total: number; totalPages: number }
  summary: {
    period: string
    expected: string
    paid: string
    pending: string
    total: number
    pendingCount: number
    overdueCount: number
    paidCount: number
  }
}

export type MemberSavingsResult = {
  member: {
    id: string
    memberCode: string
    name: string
    status: CoreMemberStatus
    joinedOn: string
  }
  plan: {
    id: string
    code: string
    amount: string
    dueDay: number
    graceDays: number
    effectiveFrom: string
    effectiveTo: string | null
    refundable: boolean
    status: string
  } | null
  accounts: Array<{
    id: string
    planId: string | null
    planCode: string | null
    accountType: SavingsAccountType
    accountLabel: string
    openedOn: string
    closedOn: string | null
    status: string
  }>
  balance: string
  balances: {
    contributionCertificate: string
    ordinarySavings: string
    voluntaryCreditFund: string
    total: string
    blocked: string
    activeLoanOutstanding: string
    available: {
      contributionCertificate: string
      ordinarySavings: string
      voluntaryCreditFund: string
      total: string
    }
  }
  totals: {
    contributions: string
    withdrawals: string
    credits: string
    debits: string
    entries: number
  }
  dues: {
    expected: string
    paidAmount: string
    pendingAmount: string
    total: number
    pendingCount: number
    overdueCount: number
    paidCount: number
  }
  adminFees: {
    collected: string
    spent: string
    available: string
  }
}

export type StatementItem = {
  id: string
  movementType: string
  accountType: SavingsAccountType
  amount: string
  signedAmount: string
  runningBalance: string
  valueDate: string
  recognizedAt: string
  note: string | null
  journalEntry: {
    id: string
    entryNumber: string
    bookedOn: string
    description: string
    sourceType: string
    status: string
  } | null
  receipt: {
    id: string
    receiptNumber: string
    status: string
    grossAmount: string | null
    adminFee: string | null
  } | null
}

export type StatementResult = {
  data: StatementItem[]
  meta: { page: number; limit: number; total: number; totalPages: number }
  summary: {
    openingBalance: string
    periodCredits: string
    periodDebits: string
    closingBalance: string
    movements: number
    /** Cantidad de aportaciones/depósitos registrados en el rango. */
    depositsCount: number
    /** Suma de las aportaciones/depósitos registrados en el rango. */
    depositsTotal: string
    from: string | null
    to: string | null
  }
}

export type ContributionReceiptDto = {
  id: string
  receiptNumber: string
  paymentKind: string
  amount: string
  method: string
  medioPago: string
  capital: string
  interest: string
  penalty: string
  adminFee: string
  externalReference: string | null
  receivedOn: string
  status: FinancePaymentStatus
  confirmedAt: string | null
  createdAt: string
  receivedBy: string | null
  confirmedBy: string | null
  authorizedBy: {
    id: string
    username: string
    name: string | null
  } | null
  authorizedAt: string | null
  /** Solo aplica a comprobantes de retiro del Fondo Voluntario. */
  withdrawalType: VoluntaryWithdrawalType | null
  member: {
    id: string
    memberCode: string
    name: string
  }
  fund: {
    code: string
    name: string
    currency: string
  }
  journalEntry: {
    id: string
    entryNumber: string
    bookedOn: string
    description: string
    status: string
  } | null
  allocation: {
    id: string
    appliedAmount: string
  } | null
  due: {
    id: string
    period: string
    expectedAmount: string
    paidAmount: string
    status: SavingsDueStatus
  } | null
  savingsEntry: {
    id: string
    signedAmount: string
  } | null
}

export type RecordContributionResult = {
  receipt: ContributionReceiptDto
  created: boolean
}

export type VoluntaryWithdrawalMeta = {
  withdrawalType: VoluntaryWithdrawalType
  amount: string
  adminFee: string
  netPaid: string
  previousBalance: string
  previousBlocked: string
  previousAvailable: string
  newBalance: string
  newBlocked: string
  newAvailable: string
  receiptNumber: string
  authorizedAt: string
  authorizedBy: {
    id: string | null
    username: string | null
    name: string | null
  }
}

function isoDateTime(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null

  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function dateOnly(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function fullName(row: Pick<MemberRow, 'given_names' | 'family_names'>): string {
  return `${row.given_names} ${row.family_names}`.trim()
}

// `translate` pliega los acentos en PostgreSQL sin requerir la extensión unaccent.
const ACCENTED_CHARS = 'áàäâãåéèëêíìïîóòöôõúùüûñçýÿÁÀÄÂÃÅÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇÝŸ'
const PLAIN_CHARS = 'aaaaaaeeeeiiiiooooouuuuncyyAAAAAAEEEEIIIIOOOOOUUUUNCYY'

function accentInsensitive(expression: string): string {
  return `translate(COALESCE(${expression}, ''), '${ACCENTED_CHARS}', '${PLAIN_CHARS}')`
}

function normalizeSearchTerm(value: string): string {
  return value
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function escapeLike(value: string): string {
  return value.replace(/([\\%_])/g, '\\$1')
}

function identityHmacCandidates(value: string): string[] {
  const trimmed = value.trim()
  const normalized = trimmed.toUpperCase().replace(/[\s.-]/g, '')
  const candidates = new Set<string>()

  if (normalized) candidates.add(hmacHex(normalized))
  candidates.add(hmacHex(trimmed))
  candidates.add(hmacHex(trimmed.toLowerCase()))

  return [...candidates]
}

function money(value: unknown): string {
  return centsToMoney(moneyToCents(value as string | number | null | undefined))
}

function addDaysToIso(dateIso: string, days: number): string {
  const [year, month, day] = dateOnly(dateIso).split('-').map(Number)
  const date = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1))
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function daysBetweenIso(fromIso: string, toIso: string): number {
  const from = Date.parse(`${dateOnly(fromIso)}T00:00:00.000Z`)
  const to = Date.parse(`${dateOnly(toIso)}T00:00:00.000Z`)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0
  return Math.max(0, Math.floor((to - from) / 86_400_000))
}

/**
 * Estado efectivo de una obligación de aportación.
 *
 * No se confía en el estado almacenado (que puede quedar desactualizado al
 * cambiar la fecha o al no haberse registrado pago): se evalúa el monto
 * realmente pagado contra el esperado y, si aún no se cubre, la fecha límite
 * frente a CURRENT_DATE. Los estados exonerado/cancelado se conservan.
 */
const EFFECTIVE_DUE_STATUS_SQL = `CASE
  WHEN due.status IN ('waived', 'cancelled') THEN due.status::text
  WHEN due.paid_amount > 0 AND due.paid_amount >= due.expected_amount THEN 'paid'
  WHEN CURRENT_DATE <= due.due_on THEN 'pending'
  ELSE 'overdue'
END`

const ALLOWED_MEMBER_STATUSES = new Set<CoreMemberStatus>([
  CoreMemberStatus.ACTIVE,
  CoreMemberStatus.WARNING,
  CoreMemberStatus.SUSPENDED,
])

/** Retiro parcial: únicamente socios en estado ACTIVO. */
const ACTIVE_MEMBER_STATUSES = new Set<CoreMemberStatus>([CoreMemberStatus.ACTIVE])

/**
 * Retiro de cierre/liquidación total por renuncia: aplica al socio activo que
 * presenta su renuncia o al socio que ya fue marcado como RETIRADO.
 */
const CLOSING_MEMBER_STATUSES = new Set<CoreMemberStatus>([
  CoreMemberStatus.ACTIVE,
  CoreMemberStatus.WITHDRAWN,
])

/** Marca en la nota del movimiento que identifica un retiro de cierre. */
const CLOSING_NOTE_PREFIX = 'Liquidación por renuncia'

type VoluntaryFundSnapshot = {
  balanceCents: number
  blockedCents: number
  availableCents: number
  ownOutstandingCents: number
  guarantorOutstandingCents: number
  blockedOwnCents: number
  blockedGuarantorCents: number
}

/**
 * Disponible = (capital aportado + rendimientos acreditados) - retiros
 * acumulados - monto bloqueado en garantías. El saldo total y el bloqueo se
 * toman del cálculo contable existente; aquí solo se agrega el desglose de
 * cuánto del bloqueo corresponde a crédito propio y cuánto a garantías.
 */
async function voluntaryFundSnapshot(
  manager: EntityManager,
  memberId: string,
): Promise<VoluntaryFundSnapshot> {
  const [availability, exposure] = await Promise.all([
    memberBalanceForType(manager, memberId, 'voluntary_credit_fund'),
    memberLoanExposureBreakdown(manager, memberId),
  ])

  const balanceCents = Math.max(moneyToCents(availability.balance), 0)
  const blockedCents = Math.min(
    balanceCents,
    Math.max(moneyToCents(availability.blocked), 0),
  )
  const availableCents = Math.max(balanceCents - blockedCents, 0)
  const ownOutstandingCents = Math.max(moneyToCents(exposure.own), 0)
  const guarantorOutstandingCents = Math.max(moneyToCents(exposure.guarantor), 0)
  const blockedOwnCents = Math.min(blockedCents, ownOutstandingCents)
  const blockedGuarantorCents = Math.max(blockedCents - blockedOwnCents, 0)

  return {
    balanceCents,
    blockedCents,
    availableCents,
    ownOutstandingCents,
    guarantorOutstandingCents,
    blockedOwnCents,
    blockedGuarantorCents,
  }
}

function voluntaryWithdrawalNote(
  rawNote: string | null | undefined,
  closing: boolean,
  fallback: string,
): string {
  const clean = rawNote?.trim()
  const base = clean && clean.length >= 3 ? clean : fallback

  if (!closing) return base
  return base.startsWith(CLOSING_NOTE_PREFIX)
    ? base
    : `${CLOSING_NOTE_PREFIX}: ${base}`.slice(0, 1000)
}

async function actorDisplay(
  manager: EntityManager,
  userId: string | null | undefined,
): Promise<{ id: string | null; username: string | null; name: string | null }> {
  if (!userId) return { id: null, username: null, name: null }

  const rows = await manager.query<
    Array<{
      id: string
      username: string
      given_names: string | null
      family_names: string | null
    }>
  >(
    `SELECT users.id,
            users.username,
            person.given_names,
            person.family_names
       FROM auth.users users
       LEFT JOIN core.persons person ON person.id = users.person_id
      WHERE users.id = $1`,
    [userId],
  )

  const row = rows[0]
  if (!row) return { id: userId, username: null, name: null }

  const name = `${row.given_names ?? ''} ${row.family_names ?? ''}`.trim()

  return {
    id: row.id,
    username: row.username,
    name: name || null,
  }
}

class SavingsService {
  async listObligations(
    associationId: string,
    query: ListObligationsQuery,
    access: { memberId: string | null; canSeeAll: boolean },
  ): Promise<ObligationListResult> {
    const period = query.period ?? currentPeriod()
    const memberId = access.canSeeAll ? query.memberId : access.memberId

    if (!access.canSeeAll && !access.memberId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'El usuario no tiene un socio vinculado para consultar obligaciones.',
      )
    }

    if (!access.canSeeAll && query.memberId && query.memberId !== access.memberId) {
      throw new AppError(403, 'FORBIDDEN', 'No puedes consultar obligaciones de otro socio.')
    }

    const params: unknown[] = [associationId, period]
    const clauses = ['member.association_id = $1', 'due.period_key = $2']

    if (query.status) {
      params.push(query.status)
      clauses.push(`(${EFFECTIVE_DUE_STATUS_SQL}) = $${params.length}`)
    }

    if (memberId) {
      params.push(memberId)
      clauses.push(`due.member_id = $${params.length}`)
    }

    const search = query.search?.trim()
    if (search) {
      params.push(`%${escapeLike(normalizeSearchTerm(search))}%`)
      const patternParam = `$${params.length}`
      const hmacCandidates = identityHmacCandidates(search)
      const hmacClause = hmacCandidates.length
        ? ` OR person.identity_lookup_hmac IN (${hmacCandidates
            .map((candidate) => {
              params.push(candidate)
              return `$${params.length}`
            })
            .join(', ')})`
        : ''

      clauses.push(`(
        ${accentInsensitive('member.member_code')} ILIKE ${patternParam}
        OR ${accentInsensitive('person.given_names')} ILIKE ${patternParam}
        OR ${accentInsensitive('person.family_names')} ILIKE ${patternParam}
        OR ${accentInsensitive("(person.given_names || ' ' || person.family_names)")} ILIKE ${patternParam}
        OR ${accentInsensitive("(person.family_names || ' ' || person.given_names)")} ILIKE ${patternParam}
        OR person.identity_last4 ILIKE ${patternParam}${hmacClause}
      )`)
    }

    const where = clauses.join(' AND ')

    const summaryRows = await AppDataSource.query<DueSummaryRow[]>(
      `SELECT COALESCE(SUM(due.expected_amount), 0)::text AS expected,
              COALESCE(SUM(due.paid_amount), 0)::text AS paid,
              COALESCE(SUM(GREATEST(due.expected_amount - due.paid_amount, 0)), 0)::text AS pending,
              COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE (${EFFECTIVE_DUE_STATUS_SQL}) = 'pending')::text AS pending_count,
              COUNT(*) FILTER (WHERE (${EFFECTIVE_DUE_STATUS_SQL}) = 'overdue')::text AS overdue_count,
              COUNT(*) FILTER (WHERE (${EFFECTIVE_DUE_STATUS_SQL}) = 'paid')::text AS paid_count
         FROM savings.contribution_dues due
         INNER JOIN core.members member ON member.id = due.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE ${where}`,
      params,
    )

    const dataParams = [...params, query.limit, (query.page - 1) * query.limit]

    const rows = await AppDataSource.query<DueRow[]>(
      `SELECT due.id,
              due.member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              due.period_key::text AS period_key,
              due.due_on,
              due.expected_amount::text AS expected_amount,
              due.paid_amount::text AS paid_amount,
              GREATEST(due.expected_amount - due.paid_amount, 0)::text AS pending_amount,
              (${EFFECTIVE_DUE_STATUS_SQL}) AS status,
              due.version
         FROM savings.contribution_dues due
         INNER JOIN core.members member ON member.id = due.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE ${where}
        ORDER BY member.member_code ASC, due.due_on ASC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      dataParams,
    )

    const summary = summaryRows[0] ?? {
      expected: '0',
      paid: '0',
      pending: '0',
      total: '0',
      pending_count: '0',
      overdue_count: '0',
      paid_count: '0',
    }

    const total = Number(summary.total ?? 0)

    return {
      data: rows.map((row) => ({
        id: row.id,
        memberId: row.member_id,
        memberCode: row.member_code,
        memberName: fullName(row),
        period: row.period_key,
        dueOn: dateOnly(row.due_on),
        expectedAmount: money(row.expected_amount),
        paidAmount: money(row.paid_amount),
        pendingAmount: money(row.pending_amount),
        status: row.status,
        version: Number(row.version),
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
      summary: {
        period,
        expected: money(summary.expected),
        paid: money(summary.paid),
        pending: money(summary.pending),
        total,
        pendingCount: Number(summary.pending_count ?? 0),
        overdueCount: Number(summary.overdue_count ?? 0),
        paidCount: Number(summary.paid_count ?? 0),
      },
    }
  }

  async getMemberSavings(
    memberId: string,
    associationId: string,
  ): Promise<MemberSavingsResult> {
    const members = await AppDataSource.query<MemberRow[]>(
      `SELECT member.id,
              member.member_code,
              person.given_names,
              person.family_names,
              member.status,
              member.joined_on
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE member.id = $1 AND member.association_id = $2`,
      [memberId, associationId],
    )

    const member = members[0]

    if (!member) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    const [planRows, accountRows, fundBalances, totalsRows, dueRows, adminFeesSummary] = await Promise.all([
      AppDataSource.query<PlanRow[]>(
        `SELECT id, code, amount::text AS amount, due_day, grace_days,
                effective_from, effective_to, refundable, status
           FROM savings.contribution_plans
          WHERE association_id = $1 AND status = 'active'
          ORDER BY effective_from DESC
          LIMIT 1`,
        [associationId],
      ),
      AppDataSource.query<AccountRow[]>(
        `SELECT account.id,
                account.plan_id,
                account.account_type,
                account.opened_on,
                account.closed_on,
                account.status,
                plan.code AS plan_code
           FROM savings.member_savings_accounts account
           LEFT JOIN savings.contribution_plans plan ON plan.id = account.plan_id
          WHERE account.member_id = $1
          ORDER BY account.account_type, account.opened_on DESC`,
        [memberId],
      ),
      memberFundBalances(AppDataSource.manager, memberId),
      AppDataSource.query<SavingsTotalsRow[]>(
        `SELECT COALESCE(SUM(entry.signed_amount) FILTER (WHERE entry.signed_amount > 0), 0)::text AS credits,
                COALESCE(SUM(-entry.signed_amount) FILTER (WHERE entry.signed_amount < 0), 0)::text AS debits,
                COUNT(*)::text AS entries
           FROM savings.savings_entries entry
           INNER JOIN savings.member_savings_accounts account
             ON account.id = entry.savings_account_id
          WHERE account.member_id = $1`,
        [memberId],
      ),
      AppDataSource.query<DueSummaryRow[]>(
        `SELECT COALESCE(SUM(expected_amount), 0)::text AS expected,
                COALESCE(SUM(paid_amount), 0)::text AS paid,
                COALESCE(SUM(GREATEST(expected_amount - paid_amount, 0)), 0)::text AS pending,
                COUNT(*)::text AS total,
                COUNT(*) FILTER (WHERE (${EFFECTIVE_DUE_STATUS_SQL}) = 'pending')::text AS pending_count,
                COUNT(*) FILTER (WHERE (${EFFECTIVE_DUE_STATUS_SQL}) = 'overdue')::text AS overdue_count,
                COUNT(*) FILTER (WHERE (${EFFECTIVE_DUE_STATUS_SQL}) = 'paid')::text AS paid_count
           FROM savings.contribution_dues due
          WHERE due.member_id = $1`,
        [memberId],
      ),
      adminExpenseService.summary(associationId),
    ])

    const plan = planRows[0]
    const totals = totalsRows[0] ?? { credits: '0', debits: '0', entries: '0' }
    const dues = dueRows[0] ?? {
      expected: '0',
      paid: '0',
      pending: '0',
      total: '0',
      pending_count: '0',
      overdue_count: '0',
      paid_count: '0',
    }

    return {
      member: {
        id: member.id,
        memberCode: member.member_code,
        name: fullName(member),
        status: member.status,
        joinedOn: dateOnly(member.joined_on),
      },
      plan: plan
        ? {
            id: plan.id,
            code: plan.code,
            amount: money(plan.amount),
            dueDay: Number(plan.due_day),
            graceDays: Number(plan.grace_days),
            effectiveFrom: dateOnly(plan.effective_from),
            effectiveTo: plan.effective_to ? dateOnly(plan.effective_to) : null,
            refundable: plan.refundable,
            status: plan.status,
          }
        : null,
      accounts: accountRows.map((account) => ({
        id: account.id,
        planId: account.plan_id,
        planCode: account.plan_code,
        accountType: account.account_type,
        accountLabel: SAVINGS_ACCOUNT_LABELS[account.account_type],
        openedOn: dateOnly(account.opened_on),
        closedOn: account.closed_on ? dateOnly(account.closed_on) : null,
        status: account.status,
      })),
      balance: money(fundBalances.total),
      balances: {
        contributionCertificate: money(fundBalances.certificates),
        ordinarySavings: money(fundBalances.ordinary),
        voluntaryCreditFund: money(fundBalances.voluntary),
        total: money(fundBalances.total),
        blocked: money(fundBalances.blocked),
        activeLoanOutstanding: money(fundBalances.activeLoanOutstanding),
        available: {
          contributionCertificate: money(fundBalances.available.contribution_certificate),
          ordinarySavings: money(fundBalances.available.ordinary_savings),
          voluntaryCreditFund: money(fundBalances.available.voluntary_credit_fund),
          total: money(fundBalances.available.total),
        },
      },
      totals: {
        contributions: money(totals.credits),
        withdrawals: money(totals.debits),
        credits: money(totals.credits),
        debits: money(totals.debits),
        entries: Number(totals.entries ?? 0),
      },
      dues: {
        expected: money(dues.expected),
        paidAmount: money(dues.paid),
        pendingAmount: money(dues.pending),
        total: Number(dues.total ?? 0),
        pendingCount: Number(dues.pending_count ?? 0),
        overdueCount: Number(dues.overdue_count ?? 0),
        paidCount: Number(dues.paid_count ?? 0),
      },
      adminFees: {
        collected: adminFeesSummary.totalCollected,
        spent: adminFeesSummary.totalSpent,
        available: adminFeesSummary.availableBalance,
      },
    }
  }

  async getStatement(
    memberId: string,
    associationId: string,
    query: StatementQuery,
  ): Promise<StatementResult> {
    const members = await AppDataSource.query<MemberRow[]>(
      `SELECT member.id,
              member.member_code,
              person.given_names,
              person.family_names,
              member.status,
              member.joined_on
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE member.id = $1 AND member.association_id = $2`,
      [memberId, associationId],
    )

    if (!members[0]) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    const params: unknown[] = [memberId]
    const filters: string[] = []

    if (query.from) {
      params.push(query.from)
      filters.push(`recognized_at >= $${params.length}::date`)
    }

    if (query.to) {
      params.push(query.to)
      filters.push(`recognized_at < ($${params.length}::date + interval '1 day')`)
    }

    if (query.type) {
      params.push(query.type)
      filters.push(`movement_type = $${params.length}`)
    }

    if (query.accountType) {
      params.push(query.accountType)
      filters.push(`account_type = $${params.length}`)
    }

    const filterWhere = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : ''

    const openingDate = query.from ?? '0001-01-01'
    const closingDate = query.to ?? '9999-12-31'

    const summaryParams: unknown[] = [memberId, openingDate, closingDate]
    const summaryFilters: string[] = []

    if (query.type) {
      summaryParams.push(query.type)
      summaryFilters.push(`entry.movement_type = $${summaryParams.length}`)
    }

    if (query.accountType) {
      summaryParams.push(query.accountType)
      summaryFilters.push(`account.account_type = $${summaryParams.length}`)
    }

    const summaryFilter =
      summaryFilters.length > 0 ? ` AND ${summaryFilters.join(' AND ')}` : ''

    const summaryRows = await AppDataSource.query<StatementSummaryRow[]>(
      `SELECT COALESCE(SUM(entry.signed_amount) FILTER (WHERE entry.recognized_at < $2::date), 0)::text AS opening_balance,
              COALESCE(SUM(entry.signed_amount) FILTER (
                WHERE entry.recognized_at >= $2::date
                  AND entry.recognized_at < ($3::date + interval '1 day')
                  AND entry.signed_amount > 0
              ), 0)::text AS credits,
              COALESCE(SUM(-entry.signed_amount) FILTER (
                WHERE entry.recognized_at >= $2::date
                  AND entry.recognized_at < ($3::date + interval '1 day')
                  AND entry.signed_amount < 0
              ), 0)::text AS debits,
              COALESCE(SUM(entry.signed_amount) FILTER (
                WHERE entry.recognized_at < ($3::date + interval '1 day')
              ), 0)::text AS closing_balance,
              COUNT(*) FILTER (
                WHERE entry.recognized_at >= $2::date
                  AND entry.recognized_at < ($3::date + interval '1 day')
              )::text AS total,
              COUNT(*) FILTER (
                WHERE entry.recognized_at >= $2::date
                  AND entry.recognized_at < ($3::date + interval '1 day')
                  AND entry.signed_amount > 0
                  AND entry.movement_type NOT ILIKE '%profit%'
                  AND entry.movement_type NOT ILIKE '%interest%'
                  AND entry.movement_type NOT ILIKE '%rendimiento%'
              )::text AS deposits_count,
              COALESCE(SUM(entry.signed_amount) FILTER (
                WHERE entry.recognized_at >= $2::date
                  AND entry.recognized_at < ($3::date + interval '1 day')
                  AND entry.signed_amount > 0
                  AND entry.movement_type NOT ILIKE '%profit%'
                  AND entry.movement_type NOT ILIKE '%interest%'
                  AND entry.movement_type NOT ILIKE '%rendimiento%'
              ), 0)::text AS deposits_amount
         FROM savings.savings_entries entry
         INNER JOIN savings.member_savings_accounts account
           ON account.id = entry.savings_account_id
        WHERE account.member_id = $1${summaryFilter}`,
      summaryParams,
    )

    const dataParams = [...params, query.limit, (query.page - 1) * query.limit]

    const rows = await AppDataSource.query<StatementRow[]>(
      `WITH all_entries AS (
         SELECT entry.id,
                entry.movement_type,
                account.account_type,
                entry.signed_amount::text AS signed_amount,
                entry.signed_amount AS signed_amount_numeric,
                entry.value_date,
                entry.recognized_at,
                entry.note,
                journal.id AS journal_entry_id,
                journal.entry_number,
                journal.booked_on,
                journal.description,
                journal.source_type,
                journal.status AS entry_status,
                receipt.id AS receipt_id,
                receipt.receipt_number,
                receipt.status AS receipt_status,
                receipt.gross_amount::text AS receipt_gross_amount,
                receipt.admin_fee_amount::text AS receipt_admin_fee_amount
           FROM savings.savings_entries entry
           INNER JOIN savings.member_savings_accounts account
             ON account.id = entry.savings_account_id
           LEFT JOIN finance.journal_lines line ON line.id = entry.journal_line_id
           LEFT JOIN finance.journal_entries journal ON journal.id = line.journal_entry_id
           LEFT JOIN finance.payment_receipts receipt
             ON receipt.journal_entry_id = journal.id
            AND receipt.member_id = account.member_id
          WHERE account.member_id = $1
       ),
       filtered AS (
         SELECT * FROM all_entries
         ${filterWhere}
       )
       SELECT filtered.*,
              SUM(filtered.signed_amount_numeric) OVER (
                ORDER BY filtered.recognized_at ASC, filtered.id ASC
              )::text AS running_balance
         FROM filtered
        ORDER BY filtered.recognized_at DESC, filtered.id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      dataParams,
    )

    const summary = summaryRows[0] ?? {
      opening_balance: '0',
      credits: '0',
      debits: '0',
      closing_balance: '0',
      total: '0',
      deposits_count: '0',
      deposits_amount: '0',
    }

    const total = Number(summary.total ?? 0)

    return {
      data: rows.map((row) => ({
        id: row.id,
        movementType: row.movement_type,
        accountType: row.account_type,
        amount: money(row.signed_amount),
        signedAmount: money(row.signed_amount),
        runningBalance: money(row.running_balance),
        valueDate: dateOnly(row.value_date),
        recognizedAt: isoDateTime(row.recognized_at) ?? '',
        note: row.note,
        journalEntry: row.journal_entry_id
          ? {
              id: row.journal_entry_id,
              entryNumber: row.entry_number ?? '',
              bookedOn: row.booked_on ? dateOnly(row.booked_on) : '',
              description: row.description ?? '',
              sourceType: row.source_type ?? '',
              status: row.entry_status ?? '',
            }
          : null,
        receipt: row.receipt_id
          ? {
              id: row.receipt_id,
              receiptNumber: row.receipt_number ?? '',
              status: row.receipt_status ?? '',
              grossAmount: row.receipt_gross_amount
                ? money(row.receipt_gross_amount)
                : null,
              adminFee: row.receipt_admin_fee_amount
                ? money(row.receipt_admin_fee_amount)
                : null,
            }
          : null,
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
      summary: {
        openingBalance: money(summary.opening_balance),
        periodCredits: money(summary.credits),
        periodDebits: money(summary.debits),
        closingBalance: money(summary.closing_balance),
        movements: total,
        depositsCount: Number(summary.deposits_count ?? 0),
        depositsTotal: money(summary.deposits_amount),
        from: query.from ?? null,
        to: query.to ?? null,
      },
    }
  }

  async getReceipt(
    receiptId: string,
    associationId: string,
  ): Promise<ContributionReceiptDto> {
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
              receipt.admin_fee_amount::text AS admin_fee_amount,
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
              journal.status AS journal_status,
              allocation.id AS allocation_id,
              allocation.applied_amount::text AS applied_amount,
              due.id AS due_id,
              due.period_key::text AS period_key,
              due.expected_amount::text AS expected_amount,
              due.paid_amount::text AS due_paid_amount,
              due.status AS due_status,
              receipt.received_by,
              receipt.confirmed_by,
              actor.username AS actor_username,
              actor_person.given_names AS actor_given_names,
              actor_person.family_names AS actor_family_names,
              COALESCE(entry.id, voluntary_entry.id) AS savings_entry_id,
              COALESCE(entry.signed_amount, voluntary_entry.signed_amount)::text AS signed_amount,
              voluntary_entry.note AS savings_entry_note
         FROM finance.payment_receipts receipt
         INNER JOIN core.members member ON member.id = receipt.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN finance.funds fund ON fund.id = receipt.fund_id
         LEFT JOIN finance.journal_entries journal ON journal.id = receipt.journal_entry_id
         LEFT JOIN auth.users actor ON actor.id = COALESCE(receipt.confirmed_by, receipt.received_by)
         LEFT JOIN core.persons actor_person ON actor_person.id = actor.person_id
         LEFT JOIN finance.payment_allocations allocation ON allocation.receipt_id = receipt.id
         LEFT JOIN savings.contribution_dues due ON due.id = allocation.contribution_due_id
         LEFT JOIN savings.savings_entries entry ON entry.payment_allocation_id = allocation.id
         LEFT JOIN LATERAL (
           SELECT savings_entry.id,
                  savings_entry.signed_amount,
                  savings_entry.note
             FROM savings.savings_entries savings_entry
             INNER JOIN finance.journal_lines journal_line
               ON journal_line.id = savings_entry.journal_line_id
            WHERE journal_line.journal_entry_id = journal.id
            ORDER BY savings_entry.recognized_at ASC, savings_entry.id ASC
            LIMIT 1
         ) voluntary_entry ON journal.id IS NOT NULL
        WHERE receipt.id = $1 AND receipt.association_id = $2`,
      [receiptId, associationId],
    )

    const row = rows[0]

    if (!row) {
      throw new AppError(404, 'RECEIPT_NOT_FOUND', 'El comprobante no existe en esta organización.')
    }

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
      adminFee: money(row.admin_fee_amount ?? '0.00'),
      externalReference: row.external_reference,
      receivedOn: dateOnly(row.received_on),
      status: row.status,
      confirmedAt: isoDateTime(row.confirmed_at),
      createdAt: isoDateTime(row.created_at) ?? '',
      receivedBy: row.received_by,
      confirmedBy: row.confirmed_by,
      authorizedBy: (() => {
        const actorId = row.confirmed_by ?? row.received_by
        if (!actorId) return null
        const actorName = `${row.actor_given_names ?? ''} ${row.actor_family_names ?? ''}`.trim()
        return {
          id: actorId,
          username: row.actor_username ?? '',
          name: actorName || null,
        }
      })(),
      authorizedAt: isoDateTime(row.confirmed_at ?? row.created_at),
      withdrawalType:
        row.payment_kind === 'voluntary_withdrawal'
          ? row.savings_entry_note?.startsWith(CLOSING_NOTE_PREFIX)
            ? 'closing'
            : 'partial'
          : null,
      member: {
        id: row.member_id,
        memberCode: row.member_code,
        name: `${row.given_names} ${row.family_names}`.trim(),
      },
      fund: {
        code: row.fund_code,
        name: row.fund_name,
        currency: row.currency,
      },
      journalEntry: row.journal_entry_id
        ? {
            id: row.journal_entry_id,
            entryNumber: row.entry_number ?? '',
            bookedOn: row.booked_on ? dateOnly(row.booked_on) : '',
            description: row.entry_description ?? '',
            status: row.journal_status ?? '',
          }
        : null,
      allocation: row.allocation_id
        ? { id: row.allocation_id, appliedAmount: money(row.applied_amount) }
        : null,
      due:
        row.due_id && row.period_key
          ? {
              id: row.due_id,
              period: row.period_key,
              expectedAmount: money(row.expected_amount),
              paidAmount: money(row.due_paid_amount),
              status: row.due_status ?? SavingsDueStatus.PENDING,
            }
          : null,
      savingsEntry: row.savings_entry_id
        ? { id: row.savings_entry_id, signedAmount: money(row.signed_amount) }
        : null,
    }
  }

  /** Resuelve el socio dueño de un comprobante para `requireSelfOrPermission`. */
  async receiptMemberId(receiptId: string, associationId: string): Promise<string> {
    const rows = await AppDataSource.query<Array<{ member_id: string }>>(
      `SELECT member_id
         FROM finance.payment_receipts
        WHERE id = $1 AND association_id = $2`,
      [receiptId, associationId],
    )

    if (!rows[0]) {
      throw new AppError(404, 'RECEIPT_NOT_FOUND', 'El comprobante no existe en esta organización.')
    }

    return rows[0].member_id
  }

  async recordContribution(
    associationId: string,
    input: CreateContributionInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ): Promise<RecordContributionResult> {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const reservation = await beginIdempotency(manager, {
        associationId,
        actorUserId: context.actorUserId,
        operation: 'savings.contribution.create',
        key: idempotencyKey ?? input.idempotencyKey,
        request: {
          memberId: input.memberId,
          period: input.period,
          amount: input.amount,
          method: input.method,
          paidAt: input.paidAt ?? null,
          externalReference: input.externalReference ?? null,
          note: input.note ?? null,
        },
      })

      if (reservation.existingResourceId) {
        return { receiptId: reservation.existingResourceId, created: false }
      }

      const fund = await getFundForUpdate(manager, associationId, 'savings')
      const accounts = await getFundAccounts(manager, fund)

      if (!accounts.memberCertificate) {
        throw new AppError(
          500,
          'FUND_NOT_CONFIGURED',
          'El fondo de ahorro no tiene la cuenta de certificados de aportación.',
        )
      }

      const member = await manager.findOne(Member, {
        where: { id: input.memberId, associationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!member) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      if (!ALLOWED_MEMBER_STATUSES.has(member.status)) {
        throw new AppError(
          409,
          'MEMBER_NOT_ELIGIBLE_FOR_CONTRIBUTION',
          'El socio no está habilitado para registrar aportaciones en su estado actual.',
          [{ field: 'memberId', message: `Estado actual: ${member.status}.` }],
        )
      }

      const bookedOn = defaultBookedOn(input.paidAt)
      await assertPeriodOpen(manager, fund.id, bookedOn)

      const plan = await this.activePlan(
        manager,
        associationId,
        periodBounds(input.period).end,
      )

      if (!plan) {
        throw new AppError(
          422,
          'NO_ACTIVE_CONTRIBUTION_PLAN',
          'No existe un plan de aportación activo para el período indicado.',
        )
      }

      const configuration = await configurationService.getOrCreate(manager, associationId)
      const amountCents = moneyToCents(input.amount)
      const configuredCents = moneyToCents(configuration.montoAportacionMensual)

      if (!configuration.permiteExcepcionMonto && amountCents !== configuredCents) {
        throw new AppError(
          422,
          'CONTRIBUTION_AMOUNT_MUST_BE_FIXED',
          `La cuota mensual está configurada en ${centsToMoney(configuredCents)} y no admite montos distintos.`,
          [
            {
              field: 'amount',
              message:
                'La administración debe habilitar la excepción de monto en la configuración para registrar un valor diferente.',
            },
          ],
        )
      }

      const account = await this.getOrCreateSavingsAccount(
        manager,
        input.memberId,
        plan,
        'contribution_certificate',
      )

      let due = await manager.findOne(ContributionDue, {
        where: { memberId: input.memberId, periodKey: input.period },
        lock: { mode: 'pessimistic_write' },
      })

      if (due && (due.status === SavingsDueStatus.WAIVED || due.status === SavingsDueStatus.CANCELLED)) {
        throw new AppError(
          409,
          'DUE_NOT_PAYABLE',
          `La obligación del período ${input.period} está en estado "${due.status}" y no admite pagos.`,
        )
      }

      if (!due) {
        const year = Number(input.period.slice(0, 4))
        const month = Number(input.period.slice(5, 7))
        const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
        const dueDay = Math.min(Math.max(Number(plan.dueDay), 1), lastDay)

        due = await manager.save(
          manager.create(ContributionDue, {
            memberId: input.memberId,
            savingsAccountId: account.id,
            planId: plan.id,
            periodKey: input.period,
            dueOn: `${input.period}-${String(dueDay).padStart(2, '0')}`,
            expectedAmount: money(configuration.montoAportacionMensual ?? plan.amount),
            paidAmount: '0.00',
            status: SavingsDueStatus.PENDING,
          }),
        )
      }

      const expectedCents = moneyToCents(due.expectedAmount)
      const paidCents = moneyToCents(due.paidAmount)
      const pendingCents = Math.max(expectedCents - paidCents, 0)

      if (amountCents > pendingCents) {
        throw new AppError(
          422,
          'CONTRIBUTION_EXCEEDS_PENDING',
          `El monto excede el saldo pendiente del período ${input.period}.`,
          [
            {
              field: 'amount',
              message: `Pendiente: ${centsToMoney(pendingCents)}; recibido: ${centsToMoney(amountCents)}.`,
            },
          ],
        )
      }

      const adminFeeCents = Math.min(
        amountCents,
        Math.max(
          moneyToCents(configuration.montoGastoAdministrativoAhorroMensual ?? '1.00'),
          0,
        ),
      )
      const netCents = amountCents - adminFeeCents

      const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
      const receiptNumber = await nextReceiptNumber(manager, associationId)

      const { entry, lines } = await createJournalEntry(manager, {
        fundId: fund.id,
        entryNumber,
        bookedOn,
        description: `Aportación ${input.period} · ${member.memberCode}`,
        sourceType: 'savings_contribution',
        createdBy: context.actorUserId ?? member.id,
        postedBy: context.actorUserId ?? member.id,
        lines: [
          {
            accountId: accounts.cash.id,
            memberId: member.id,
            debitCents: amountCents,
            creditCents: 0,
            note: `Aportación ${input.period}`,
          },
          ...(netCents > 0
            ? [
                {
                  accountId: accounts.memberCertificate.id,
                  memberId: member.id,
                  debitCents: 0,
                  creditCents: netCents,
                  note: `Ahorro neto · Aportación ${input.period}`,
                },
              ]
            : []),
          ...(adminFeeCents > 0
            ? [
                {
                  accountId: accounts.income.id,
                  memberId: member.id,
                  debitCents: 0,
                  creditCents: adminFeeCents,
                  note: `Gasto Administrativo Ahorro Mensual · ${member.memberCode}`,
                },
              ]
            : []),
        ],
      })

      const confirmed = input.confirmed !== false
      const receipt = await manager.save(
        manager.create(PaymentReceipt, {
          associationId,
          fundId: fund.id,
          memberId: member.id,
          receiptNumber,
          paymentKind: 'savings_contribution',
          grossAmount: centsToMoney(amountCents),
          paymentMethod: input.method,
          medioPago: medioPagoFor(input.method),
          capitalAmount: centsToMoney(netCents),
          interestAmount: '0.00',
          penaltyAmount: '0.00',
          adminFeeAmount: centsToMoney(adminFeeCents),
          externalReference: input.externalReference ?? null,
          receivedOn: bookedOn,
          status: confirmed
            ? FinancePaymentStatus.CONFIRMED
            : FinancePaymentStatus.PENDING_VERIFICATION,
          receivedBy: context.actorUserId,
          confirmedBy: confirmed ? context.actorUserId : null,
          confirmedAt: confirmed ? new Date() : null,
          reversalOfId: null,
          journalEntryId: entry.id,
          idempotencyKeyHmac: null,
        }),
      )

      await manager.query(
        'UPDATE finance.journal_entries SET source_id = $1 WHERE id = $2',
        [receipt.id, entry.id],
      )

      const allocation = await manager.save(
        manager.create(PaymentAllocation, {
          receiptId: receipt.id,
          contributionDueId: due.id,
          loanInstallmentId: null,
          premiumObligationId: null,
          fineId: null,
          interestAccrualId: null,
          appliedAmount: centsToMoney(amountCents),
          principalComponent: centsToMoney(amountCents),
          interestComponent: '0.00',
          penaltyComponent: '0.00',
        }),
      )

      const creditLine = lines.find(
        (line) =>
          line.accountId === accounts.memberCertificate?.id &&
          moneyToCents(line.credit) > 0,
      )

      await manager.save(
        manager.create(SavingsEntry, {
          savingsAccountId: account.id,
          paymentAllocationId: allocation.id,
          journalLineId: creditLine?.id ?? null,
          movementType: 'contribution',
          signedAmount: centsToMoney(netCents),
          valueDate: bookedOn,
          recognizedAt: new Date(),
          note: input.note ?? `Aportación ${input.period}`,
        }),
      )

      const newPaidCents = paidCents + amountCents
      due.paidAmount = centsToMoney(newPaidCents)
      due.status =
        newPaidCents >= expectedCents ? SavingsDueStatus.PAID : SavingsDueStatus.PARTIAL
      await manager.save(due)

      await completeIdempotency(manager, reservation.record, receipt.id, 201)

      return {
        receiptId: receipt.id,
        created: true,
        audit: {
          receiptNumber,
          entryNumber,
          amount: centsToMoney(amountCents),
          adminFee: centsToMoney(adminFeeCents),
          netAmount: centsToMoney(netCents),
          period: input.period,
          memberId: member.id,
          memberCode: member.memberCode,
          journalEntryId: entry.id,
          dueId: due.id,
          dueStatus: due.status,
          confirmed,
        },
      }
    })

    if (result.created && 'audit' in result && result.audit) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'savings.contribution_recorded',
        entitySchema: 'finance',
        entityTable: 'payment_receipts',
        entityId: result.receiptId,
        after: {
          receiptNumber: result.audit.receiptNumber,
          journalEntryId: result.audit.journalEntryId,
          journalEntryNumber: result.audit.entryNumber,
          memberId: result.audit.memberId,
          memberCode: result.audit.memberCode,
          period: result.audit.period,
          amount: result.audit.amount,
          adminFee: result.audit.adminFee,
          netAmount: result.audit.netAmount,
          dueId: result.audit.dueId,
          dueStatus: result.audit.dueStatus,
          confirmed: result.audit.confirmed,
        },
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })

      await notificationsService.createForMember({
        memberId: result.audit.memberId,
        kind: 'contributions',
        title: 'Aportación registrada',
        message: result.audit.confirmed
          ? `Se registró tu aportación de ${result.audit.amount} para el período ${result.audit.period}. Comprobante ${result.audit.receiptNumber}.`
          : `Se registró tu aportación de ${result.audit.amount} para el período ${result.audit.period} y quedó pendiente de confirmación. Comprobante ${result.audit.receiptNumber}.`,
        relatedEntityType: 'payment_receipt',
        relatedEntityId: result.receiptId,
      })
    }

    return {
      receipt: await this.getReceipt(result.receiptId, associationId),
      created: result.created,
    }
  }

  async recordVoluntaryDeposit(
    associationId: string,
    input: CreateVoluntaryDepositInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ): Promise<{ receipt: ContributionReceiptDto; created: boolean }> {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const reservation = await beginIdempotency(manager, {
        associationId,
        actorUserId: context.actorUserId,
        operation: 'savings.voluntary_deposit.create',
        key: idempotencyKey ?? input.idempotencyKey,
        request: {
          memberId: input.memberId,
          amount: input.amount,
          method: input.method,
          occurredAt: input.occurredAt ?? null,
          externalReference: input.externalReference ?? null,
          note: input.note ?? null,
        },
      })

      if (reservation.existingResourceId) {
        return { receiptId: reservation.existingResourceId, created: false, audit: null }
      }

      const fund = await getFundForUpdate(manager, associationId, 'loan')
      const accounts = await getFundAccounts(manager, fund)

      if (!accounts.voluntaryCredit) {
        throw new AppError(
          500,
          'FUND_NOT_CONFIGURED',
          'El fondo de crédito no tiene la cuenta de pasivo del fondo voluntario.',
        )
      }

      const member = await manager.findOne(Member, {
        where: { id: input.memberId, associationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!member) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      if (!ALLOWED_MEMBER_STATUSES.has(member.status)) {
        throw new AppError(
          409,
          'MEMBER_NOT_ELIGIBLE_FOR_VOLUNTARY_DEPOSIT',
          'El socio no está habilitado para depositar en el fondo voluntario en su estado actual.',
          [{ field: 'memberId', message: `Estado actual: ${member.status}.` }],
        )
      }

      const configuration = await configurationService.getOrCreate(manager, associationId)
      const minimumCents = moneyToCents(configuration.montoMinimoFondoVoluntario)
      const amountCents = moneyToCents(input.amount)

      if (amountCents < minimumCents) {
        throw new AppError(
          422,
          'VOLUNTARY_DEPOSIT_BELOW_MINIMUM',
          `El depósito mínimo del fondo voluntario es ${centsToMoney(minimumCents)}.`,
          [
            {
              field: 'amount',
              message: `Recibido: ${centsToMoney(amountCents)}; mínimo: ${centsToMoney(minimumCents)}.`,
            },
          ],
        )
      }

      const bookedOn = defaultBookedOn(input.occurredAt)
      await assertPeriodOpen(manager, fund.id, bookedOn)

      const account = await this.getOrCreateSavingsAccount(
        manager,
        member.id,
        null,
        'voluntary_credit_fund',
      )

      const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
      const receiptNumber = await nextReceiptNumber(manager, associationId)
      const { entry, lines } = await createJournalEntry(manager, {
        fundId: fund.id,
        entryNumber,
        bookedOn,
        description: `Depósito fondo voluntario · ${member.memberCode}`,
        sourceType: 'voluntary_fund_deposit',
        createdBy: context.actorUserId ?? member.id,
        postedBy: context.actorUserId ?? member.id,
        lines: [
          {
            accountId: accounts.cash.id,
            memberId: member.id,
            debitCents: amountCents,
            creditCents: 0,
            note: input.note ?? 'Depósito fondo voluntario',
          },
          {
            accountId: accounts.voluntaryCredit.id,
            memberId: member.id,
            debitCents: 0,
            creditCents: amountCents,
            note: input.note ?? 'Depósito fondo voluntario',
          },
        ],
      })

      const receipt = await manager.save(
        manager.create(PaymentReceipt, {
          associationId,
          fundId: fund.id,
          memberId: member.id,
          receiptNumber,
          paymentKind: 'voluntary_deposit',
          grossAmount: centsToMoney(amountCents),
          paymentMethod: input.method,
          medioPago: medioPagoFor(input.method),
          capitalAmount: centsToMoney(amountCents),
          interestAmount: '0.00',
          penaltyAmount: '0.00',
          externalReference: input.externalReference ?? null,
          receivedOn: bookedOn,
          status: FinancePaymentStatus.CONFIRMED,
          receivedBy: context.actorUserId,
          confirmedBy: context.actorUserId,
          confirmedAt: new Date(),
          reversalOfId: null,
          journalEntryId: entry.id,
          idempotencyKeyHmac: null,
        }),
      )

      await manager.query(
        'UPDATE finance.journal_entries SET source_id = $1 WHERE id = $2',
        [receipt.id, entry.id],
      )

      const creditLine = lines.find((line) => moneyToCents(line.credit) > 0)

      await manager.save(
        manager.create(SavingsEntry, {
          savingsAccountId: account.id,
          paymentAllocationId: null,
          journalLineId: creditLine?.id ?? null,
          movementType: 'voluntary_deposit',
          signedAmount: centsToMoney(amountCents),
          valueDate: bookedOn,
          recognizedAt: new Date(),
          note: input.note ?? 'Depósito al fondo voluntario para crédito',
        }),
      )

      await completeIdempotency(manager, reservation.record, receipt.id, 201)

      return {
        receiptId: receipt.id,
        created: true,
        audit: {
          receiptNumber,
          entryNumber,
          amount: centsToMoney(amountCents),
          memberId: member.id,
          memberCode: member.memberCode,
          journalEntryId: entry.id,
        },
      }
    })

    if (result.audit) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'savings.voluntary_deposit_recorded',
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
        kind: 'contributions',
        title: 'Depósito al fondo voluntario registrado',
        message: `Se registró un depósito de ${result.audit.amount} al fondo voluntario para crédito. Comprobante ${result.audit.receiptNumber}.`,
        relatedEntityType: 'payment_receipt',
        relatedEntityId: result.receiptId,
      })
    }

    return {
      receipt: await this.getReceipt(result.receiptId, associationId),
      created: result.created,
    }
  }

  async withdrawVoluntaryFund(
    associationId: string,
    input: CreateVoluntaryWithdrawalInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ): Promise<{
    receipt: ContributionReceiptDto
    created: boolean
    withdrawal: VoluntaryWithdrawalMeta | null
  }> {
    const withdrawalType: VoluntaryWithdrawalType = input.withdrawalType ?? 'partial'
    const closing = withdrawalType === 'closing'
    const cleanNote = input.note?.trim() || null

    const result = await AppDataSource.transaction(async (manager) => {
      // Toda la operación (idempotencia, bloqueo de saldos, asiento, comprobante
      // y movimiento) ocurre en una única transacción PostgreSQL. Cualquier
      // error lanza una excepción y TypeORM ejecuta ROLLBACK completo.
      await lockAssociation(manager, associationId)

      const reservation = await beginIdempotency(manager, {
        associationId,
        actorUserId: context.actorUserId,
        operation: 'savings.voluntary_withdrawal.create',
        key: idempotencyKey ?? input.idempotencyKey,
        request: {
          memberId: input.memberId,
          amount: input.amount,
          method: input.method,
          withdrawalType,
          occurredAt: input.occurredAt ?? null,
          externalReference: input.externalReference ?? null,
          note: cleanNote,
        },
      })

      if (reservation.existingResourceId) {
        return {
          receiptId: reservation.existingResourceId,
          created: false,
          audit: null,
          withdrawal: null,
        }
      }

      const amountCents = moneyToCents(input.amount)

      if (amountCents <= 0) {
        throw new AppError(
          422,
          'INVALID_WITHDRAWAL_AMOUNT',
          'El monto a retirar debe ser mayor a $0.00.',
          [{ field: 'amount', message: 'Monto inválido.' }],
        )
      }

      const fund = await getFundForUpdate(manager, associationId, 'loan')
      const accounts = await getFundAccounts(manager, fund)

      if (!accounts.voluntaryCredit) {
        throw new AppError(
          500,
          'FUND_NOT_CONFIGURED',
          'El fondo de crédito no tiene la cuenta de pasivo del fondo voluntario.',
        )
      }

      const member = await manager.findOne(Member, {
        where: { id: input.memberId, associationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!member) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      // Regla de estado: retiro parcial solo para socios ACTIVOS; el retiro de
      // cierre/liquidación total por renuncia se marca explícitamente y solo
      // aplica a socios activos o ya retirados.
      if (closing) {
        if (!CLOSING_MEMBER_STATUSES.has(member.status)) {
          throw new AppError(
            409,
            'MEMBER_NOT_ELIGIBLE_FOR_CLOSING',
            'El retiro de cierre o liquidación total solo aplica a socios activos o retirados por renuncia.',
            [
              {
                field: 'withdrawalType',
                message: `Estado actual del socio: ${member.status}.`,
              },
            ],
          )
        }
      } else if (!ACTIVE_MEMBER_STATUSES.has(member.status)) {
        throw new AppError(
          409,
          'MEMBER_NOT_ACTIVE_FOR_WITHDRAWAL',
          'El socio debe estar en estado Activo para procesar un retiro parcial del Fondo Voluntario. Si es liquidación total por renuncia, registra el retiro de cierre/liquidación.',
          [{ field: 'memberId', message: `Estado actual: ${member.status}.` }],
        )
      }

      const bookedOn = defaultBookedOn(input.occurredAt)
      await assertPeriodOpen(manager, fund.id, bookedOn)

      const snapshot = await voluntaryFundSnapshot(manager, member.id)
      const { balanceCents, blockedCents, availableCents } = snapshot
      const configuration = await configurationService.getOrCreate(manager, associationId)
      const minimumWithdrawalDays = Math.max(
        Number(configuration.plazoMinimoRetiroAhorroDias ?? 365),
        0,
      )

      // Regla de Ahorro Anual: antes de un retiro parcial deben transcurrir los
      // días configurados desde el primer depósito del ciclo. La baja formal
      // (closing) se liquida por el flujo dedicado de liquidación de haberes.
      if (!closing && minimumWithdrawalDays > 0 && amountCents > 0) {
        const firstDepositRows = await manager.query<
          Array<{ first_deposit_on: string | null }>
        >(
          `SELECT MIN(entry.value_date)::text AS first_deposit_on
             FROM savings.member_savings_accounts account
             INNER JOIN savings.savings_entries entry
               ON entry.savings_account_id = account.id
            WHERE account.member_id = $1
              AND account.account_type = 'voluntary_credit_fund'
              AND entry.movement_type = 'voluntary_deposit'
              AND entry.signed_amount > 0`,
          [member.id],
        )
        const firstDepositOn = firstDepositRows[0]?.first_deposit_on ?? null
        if (firstDepositOn) {
          const eligibleOn = addDaysToIso(firstDepositOn, minimumWithdrawalDays)
          if (bookedOn < eligibleOn) {
            const elapsed = daysBetweenIso(firstDepositOn, bookedOn)
            throw new AppError(
              422,
              'ANNUAL_SAVINGS_LOCK_PERIOD',
              `El Ahorro Anual requiere ${minimumWithdrawalDays} días de permanencia desde el primer depósito. El retiro estará disponible desde ${eligibleOn}.`,
              [
                {
                  field: 'amount',
                  message: `Primer depósito: ${firstDepositOn}; días transcurridos: ${elapsed} de ${minimumWithdrawalDays}; retiro habilitado desde: ${eligibleOn}.`,
                },
              ],
            )
          }
        }
      }

      if (closing) {
        if (blockedCents > 0) {
          throw new AppError(
            409,
            'VOLUNTARY_CLOSING_BLOCKED_FUNDS',
            'No se puede liquidar el Fondo Voluntario mientras exista saldo bloqueado por garantía de créditos vigentes, sea crédito propio o como garante.',
            [
              {
                field: 'amount',
                message: `Bloqueado en garantías: ${centsToMoney(blockedCents)} (crédito propio ${centsToMoney(snapshot.blockedOwnCents)}; como garante ${centsToMoney(snapshot.blockedGuarantorCents)}).`,
              },
            ],
          )
        }

        if (availableCents <= 0) {
          throw new AppError(
            422,
            'INSUFFICIENT_VOLUNTARY_FUND_AVAILABLE',
            'El socio no tiene saldo disponible para liquidar en el Fondo Voluntario.',
            [{ field: 'amount', message: `Disponible: ${centsToMoney(availableCents)}.` }],
          )
        }

        if (amountCents !== availableCents) {
          throw new AppError(
            422,
            'VOLUNTARY_CLOSING_REQUIRES_TOTAL',
            'El retiro de cierre o liquidación debe retirar la totalidad del saldo disponible del socio.',
            [
              {
                field: 'amount',
                message: `Disponible total: ${centsToMoney(availableCents)}; monto solicitado: ${centsToMoney(amountCents)}.`,
              },
            ],
          )
        }

        if (!cleanNote || cleanNote.length < 3) {
          throw new AppError(
            422,
            'VOLUNTARY_CLOSING_REASON_REQUIRED',
            'Indica el motivo del retiro de cierre o liquidación por renuncia.',
            [{ field: 'note', message: 'El motivo es obligatorio para el retiro de cierre.' }],
          )
        }
      } else if (amountCents > availableCents) {
        throw new AppError(
          422,
          'INSUFFICIENT_VOLUNTARY_FUND_AVAILABLE',
          'El monto solicitado supera el saldo disponible para retiro. El saldo bloqueado por créditos propios o garantías no puede retirarse bajo ninguna circunstancia.',
          [
            {
              field: 'amount',
              message: `Disponible: ${centsToMoney(availableCents)}; bloqueado en garantías: ${centsToMoney(blockedCents)} (crédito propio ${centsToMoney(snapshot.blockedOwnCents)}; como garante ${centsToMoney(snapshot.blockedGuarantorCents)}); saldo total: ${centsToMoney(balanceCents)}.`,
            },
          ],
        )
      }

      // Gasto Administrativo: se descuenta automáticamente del monto retirado y
      // se registra como ingreso de la Caja (cuenta de ingresos del fondo). El
      // socio recibe el neto; el pasivo del socio se debita por el bruto.
      const adminFeeCents = Math.min(
        amountCents,
        Math.max(moneyToCents(configuration.montoGastoAdministrativo ?? '1.00'), 0),
      )
      const netCashCents = amountCents - adminFeeCents
      const cashCents = moneyToCents(await cashBalance(manager, accounts.cash.id))

      if (netCashCents > cashCents) {
        throw new AppError(
          422,
          'INSUFFICIENT_FUNDS',
          'La caja del fondo de crédito no tiene liquidez suficiente para este retiro.',
          [
            {
              field: 'amount',
              message: `Caja disponible: ${centsToMoney(cashCents)}; neto a entregar: ${centsToMoney(netCashCents)} (retiro ${centsToMoney(amountCents)} menos gasto administrativo ${centsToMoney(adminFeeCents)}).`,
            },
          ],
        )
      }

      const account = await this.getOrCreateSavingsAccount(
        manager,
        member.id,
        null,
        'voluntary_credit_fund',
      )

      const fallbackNote = closing
        ? 'Retiro de cierre y liquidación total del Fondo Voluntario'
        : 'Retiro del Fondo Voluntario para crédito'
      const movementNote = voluntaryWithdrawalNote(cleanNote, closing, fallbackNote)
      const authorizedAt = new Date()
      const actor = await actorDisplay(manager, context.actorUserId)

      const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
      const receiptNumber = await nextReceiptNumber(manager, associationId)
      const { entry, lines } = await createJournalEntry(manager, {
        fundId: fund.id,
        entryNumber,
        bookedOn,
        description: closing
          ? `Retiro de cierre/liquidación fondo voluntario · ${member.memberCode}`
          : `Retiro fondo voluntario · ${member.memberCode}`,
        sourceType: 'voluntary_fund_withdrawal',
        createdBy: context.actorUserId ?? member.id,
        postedBy: context.actorUserId ?? member.id,
        lines: [
          {
            accountId: accounts.voluntaryCredit.id,
            memberId: member.id,
            debitCents: amountCents,
            creditCents: 0,
            note: movementNote,
          },
          {
            accountId: accounts.cash.id,
            memberId: member.id,
            debitCents: 0,
            creditCents: netCashCents,
            note: movementNote,
          },
          ...(adminFeeCents > 0
            ? [
                {
                  accountId: accounts.income.id,
                  memberId: member.id,
                  debitCents: 0,
                  creditCents: adminFeeCents,
                  note: `Gasto Administrativo ${centsToMoney(adminFeeCents)} · ${member.memberCode}`,
                },
              ]
            : []),
        ],
      })

      const receipt = await manager.save(
        manager.create(PaymentReceipt, {
          associationId,
          fundId: fund.id,
          memberId: member.id,
          receiptNumber,
          paymentKind: 'voluntary_withdrawal',
          grossAmount: centsToMoney(amountCents),
          paymentMethod: input.method,
          medioPago: medioPagoFor(input.method),
          capitalAmount: centsToMoney(netCashCents),
          interestAmount: '0.00',
          penaltyAmount: '0.00',
          adminFeeAmount: centsToMoney(adminFeeCents),
          externalReference: input.externalReference?.trim() || null,
          receivedOn: bookedOn,
          status: FinancePaymentStatus.CONFIRMED,
          receivedBy: context.actorUserId,
          confirmedBy: context.actorUserId,
          confirmedAt: authorizedAt,
          reversalOfId: null,
          journalEntryId: entry.id,
          idempotencyKeyHmac: null,
        }),
      )

      await manager.query(
        'UPDATE finance.journal_entries SET source_id = $1 WHERE id = $2',
        [receipt.id, entry.id],
      )

      const debitLine = lines.find((line) => moneyToCents(line.debit) > 0)

      await manager.save(
        manager.create(SavingsEntry, {
          savingsAccountId: account.id,
          paymentAllocationId: null,
          journalLineId: debitLine?.id ?? null,
          movementType: 'voluntary_withdrawal',
          signedAmount: centsToMoney(-amountCents),
          valueDate: bookedOn,
          recognizedAt: authorizedAt,
          note: movementNote,
        }),
      )

      const after = await memberBalanceForType(
        manager,
        member.id,
        'voluntary_credit_fund',
      )
      const newBalanceCents = Math.max(moneyToCents(after.balance), 0)
      const newBlockedCents = Math.min(
        newBalanceCents,
        Math.max(moneyToCents(after.blocked), 0),
      )
      const newAvailableCents = Math.max(newBalanceCents - newBlockedCents, 0)

      const withdrawal: VoluntaryWithdrawalMeta = {
        withdrawalType,
        amount: centsToMoney(amountCents),
        adminFee: centsToMoney(adminFeeCents),
        netPaid: centsToMoney(netCashCents),
        previousBalance: centsToMoney(balanceCents),
        previousBlocked: centsToMoney(blockedCents),
        previousAvailable: centsToMoney(availableCents),
        newBalance: centsToMoney(newBalanceCents),
        newBlocked: centsToMoney(newBlockedCents),
        newAvailable: centsToMoney(newAvailableCents),
        receiptNumber,
        authorizedAt: authorizedAt.toISOString(),
        authorizedBy: actor,
      }

      await completeIdempotency(manager, reservation.record, receipt.id, 201)

      return {
        receiptId: receipt.id,
        created: true,
        withdrawal,
        audit: {
          receiptNumber,
          entryNumber,
          amount: centsToMoney(amountCents),
          adminFee: centsToMoney(adminFeeCents),
          netPaid: centsToMoney(netCashCents),
          memberId: member.id,
          memberCode: member.memberCode,
          journalEntryId: entry.id,
          withdrawalType,
          method: input.method,
          medioPago: medioPagoFor(input.method),
          externalReference: input.externalReference?.trim() || null,
          note: movementNote,
          authorizedBy: actor,
          authorizedAt: authorizedAt.toISOString(),
          previousBalance: withdrawal.previousBalance,
          previousBlocked: withdrawal.previousBlocked,
          previousAvailable: withdrawal.previousAvailable,
          newBalance: withdrawal.newBalance,
          newBlocked: withdrawal.newBlocked,
          newAvailable: withdrawal.newAvailable,
        },
      }
    })

    if (result.audit) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'savings.voluntary_withdrawal_recorded',
        entitySchema: 'finance',
        entityTable: 'payment_receipts',
        entityId: result.receiptId,
        after: result.audit,
        reason: cleanNote,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })

      await notificationsService.createForMember({
        memberId: result.audit.memberId,
        kind: 'contributions',
        title: closing
          ? 'Liquidación del Fondo Voluntario registrada'
          : 'Retiro del Fondo Voluntario registrado',
        message: closing
          ? `Se registró la liquidación total de ${result.audit.amount} del Fondo Voluntario para crédito. Comprobante ${result.audit.receiptNumber}.`
          : `Se registró un retiro de ${result.audit.amount} del Fondo Voluntario para crédito. Comprobante ${result.audit.receiptNumber}.`,
        relatedEntityType: 'payment_receipt',
        relatedEntityId: result.receiptId,
      })
    }

    return {
      receipt: await this.getReceipt(result.receiptId, associationId),
      created: result.created,
      withdrawal: result.withdrawal ?? null,
    }
  }

  async listVoluntaryFund(
    associationId: string,
  ): Promise<{
    data: Array<{
      memberId: string
      memberCode: string
      memberName: string
      memberStatus: CoreMemberStatus
      contributed: string
      withdrawn: string
      profits: string
      balance: string
      blocked: string
      available: string
      ownLoanOutstanding: string
      guarantorLoanOutstanding: string
      blockedOwn: string
      blockedGuarantor: string
      firstDepositOn: string | null
      daysInFund: number
      withdrawalEligibleOn: string | null
      daysUntilWithdrawal: number
      withdrawalLocked: boolean
      lastDepositOn: string | null
      lastMovementOn: string | null
    }>
    policy: {
      minimumWithdrawalDays: number
      adminExpense: string
      minimumDeposit: string
      attendanceFine: string
      rateValidityYear: number
    }
    summary: {
      members: number
      contributed: string
      withdrawn: string
      profits: string
      balance: string
      blocked: string
      available: string
      blockedOwn: string
      blockedGuarantor: string
    }
  }> {
    const rows = await AppDataSource.query<
      Array<{
        member_id: string
        member_code: string
        given_names: string
        family_names: string
        member_status: CoreMemberStatus
        contributed: string
        withdrawn: string
        profits: string
        balance: string
        first_deposit_on: string | null
        last_deposit_on: string | null
        last_movement_on: string | null
        own_outstanding: string
        guarantor_outstanding: string
        outstanding: string
      }>
    >(
      `SELECT member.id AS member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              member.status AS member_status,
              COALESCE(SUM(entry.signed_amount) FILTER (
                WHERE entry.movement_type = 'voluntary_deposit'
              ), 0)::text AS contributed,
              COALESCE(SUM(-entry.signed_amount) FILTER (
                WHERE entry.movement_type = 'voluntary_withdrawal'
              ), 0)::text AS withdrawn,
              COALESCE(SUM(entry.signed_amount) FILTER (
                WHERE entry.movement_type = 'profit_distribution'
              ), 0)::text AS profits,
              COALESCE(SUM(entry.signed_amount), 0)::text AS balance,
              MIN(entry.value_date) FILTER (
                WHERE entry.movement_type = 'voluntary_deposit'
              )::text AS first_deposit_on,
              MAX(entry.value_date) FILTER (
                WHERE entry.movement_type = 'voluntary_deposit'
              )::text AS last_deposit_on,
              MAX(entry.value_date)::text AS last_movement_on,
              COALESCE(loans.own_outstanding, 0)::text AS own_outstanding,
              COALESCE(loans.guarantor_outstanding, 0)::text AS guarantor_outstanding,
              COALESCE(loans.outstanding, 0)::text AS outstanding
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN savings.member_savings_accounts account
           ON account.member_id = member.id
          AND account.account_type = 'voluntary_credit_fund'
         LEFT JOIN savings.savings_entries entry
           ON entry.savings_account_id = account.id
         LEFT JOIN (
           WITH exposures AS (
             SELECT DISTINCT loan.id AS loan_id,
                    loan.member_id AS member_id,
                    loan.principal_outstanding AS amount,
                    'own'::text AS exposure_kind
               FROM credit.loans loan
              WHERE loan.status IN ('active', 'overdue')

             UNION ALL

             SELECT DISTINCT loan.id AS loan_id,
                    guarantor_member.id AS member_id,
                    loan.principal_outstanding AS amount,
                    'guarantor'::text AS exposure_kind
               FROM credit.loans loan
               INNER JOIN credit.application_guarantors guarantor
                 ON guarantor.application_id = loan.application_id
               INNER JOIN core.members guarantor_member
                 ON guarantor_member.person_id = guarantor.person_id
              WHERE loan.status IN ('active', 'overdue')
                AND guarantor_member.id <> loan.member_id
                AND COALESCE(guarantor.status, '') NOT IN ('rejected', 'cancelled')
           )
           SELECT member_id,
                  SUM(amount) FILTER (WHERE exposure_kind = 'own') AS own_outstanding,
                  SUM(amount) FILTER (WHERE exposure_kind = 'guarantor') AS guarantor_outstanding,
                  SUM(amount) AS outstanding
             FROM exposures
            GROUP BY member_id
         ) loans ON loans.member_id = member.id
        WHERE member.association_id = $1
        GROUP BY member.id, member.member_code, person.given_names,
                 person.family_names, member.status,
                 loans.own_outstanding, loans.guarantor_outstanding,
                 loans.outstanding
        ORDER BY member.member_code`,
      [associationId],
    )

    const today = todayIso()
    const todayTime = Date.parse(`${today}T00:00:00Z`)
    const configuration = await configurationService.getOrCreate(
      AppDataSource.manager,
      associationId,
    )
    const minimumWithdrawalDays = Math.max(
      Number(configuration.plazoMinimoRetiroAhorroDias ?? 365),
      0,
    )
    let totalContributed = 0
    let totalWithdrawn = 0
    let totalProfits = 0
    let totalBalance = 0
    let totalBlocked = 0
    let totalAvailable = 0
    let totalBlockedOwn = 0
    let totalBlockedGuarantor = 0

    const data = rows.map((row) => {
      const balanceCents = Math.max(moneyToCents(row.balance), 0)
      const ownOutstandingCents = Math.max(moneyToCents(row.own_outstanding), 0)
      const guarantorOutstandingCents = Math.max(
        moneyToCents(row.guarantor_outstanding),
        0,
      )
      const outstandingCents = Math.max(moneyToCents(row.outstanding), 0)
      const blockedCents = Math.min(balanceCents, outstandingCents)
      const availableCents = Math.max(balanceCents - blockedCents, 0)
      const blockedOwnCents = Math.min(blockedCents, ownOutstandingCents)
      const blockedGuarantorCents = Math.max(blockedCents - blockedOwnCents, 0)
      const contributedCents = Math.max(moneyToCents(row.contributed), 0)
      const withdrawnCents = Math.max(moneyToCents(row.withdrawn), 0)
      const profitCents = Math.max(moneyToCents(row.profits), 0)
      const firstDepositOn = row.first_deposit_on
        ? dateOnly(row.first_deposit_on)
        : null
      const daysInFund = firstDepositOn
        ? Math.max(
            0,
            Math.floor(
              (todayTime - Date.parse(`${firstDepositOn}T00:00:00Z`)) /
                86_400_000,
            ),
          )
        : 0
      const withdrawalEligibleOn = firstDepositOn
        ? addDaysToIso(firstDepositOn, minimumWithdrawalDays)
        : null
      const daysUntilWithdrawal =
        withdrawalEligibleOn && minimumWithdrawalDays > 0
          ? Math.max(0, minimumWithdrawalDays - daysInFund)
          : 0
      const withdrawalLocked =
        Boolean(firstDepositOn) &&
        minimumWithdrawalDays > 0 &&
        daysInFund < minimumWithdrawalDays

      totalContributed += contributedCents
      totalWithdrawn += withdrawnCents
      totalProfits += profitCents
      totalBalance += balanceCents
      totalBlocked += blockedCents
      totalAvailable += availableCents
      totalBlockedOwn += blockedOwnCents
      totalBlockedGuarantor += blockedGuarantorCents

      return {
        memberId: row.member_id,
        memberCode: row.member_code,
        memberName: `${row.given_names} ${row.family_names}`.trim(),
        memberStatus: row.member_status,
        contributed: centsToMoney(contributedCents),
        withdrawn: centsToMoney(withdrawnCents),
        profits: centsToMoney(profitCents),
        balance: centsToMoney(balanceCents),
        blocked: centsToMoney(blockedCents),
        available: centsToMoney(availableCents),
        ownLoanOutstanding: centsToMoney(ownOutstandingCents),
        guarantorLoanOutstanding: centsToMoney(guarantorOutstandingCents),
        blockedOwn: centsToMoney(blockedOwnCents),
        blockedGuarantor: centsToMoney(blockedGuarantorCents),
        firstDepositOn,
        daysInFund,
        withdrawalEligibleOn,
        daysUntilWithdrawal,
        withdrawalLocked,
        lastDepositOn: row.last_deposit_on
          ? dateOnly(row.last_deposit_on)
          : null,
        lastMovementOn: row.last_movement_on
          ? dateOnly(row.last_movement_on)
          : null,
      }
    })

    return {
      data,
      policy: {
        minimumWithdrawalDays,
        adminExpense: money(configuration.montoGastoAdministrativo ?? '1.00'),
        minimumDeposit: money(configuration.montoMinimoFondoVoluntario ?? '0.00'),
        attendanceFine: money(configuration.montoMultaInasistenciaReunion ?? '5.00'),
        rateValidityYear: Number(
          configuration.periodoVigenciaTasasAnio ?? new Date().getUTCFullYear(),
        ),
      },
      summary: {
        members: data.length,
        contributed: centsToMoney(totalContributed),
        withdrawn: centsToMoney(totalWithdrawn),
        profits: centsToMoney(totalProfits),
        balance: centsToMoney(totalBalance),
        blocked: centsToMoney(totalBlocked),
        available: centsToMoney(totalAvailable),
        blockedOwn: centsToMoney(totalBlockedOwn),
        blockedGuarantor: centsToMoney(totalBlockedGuarantor),
      },
    }
  }

  async confirmContribution(
    receiptId: string,
    associationId: string,
    context: AuditContext,
  ): Promise<ContributionReceiptDto> {
    const result = await AppDataSource.transaction(async (manager) => {
      const receipt = await manager.findOne(PaymentReceipt, {
        where: { id: receiptId, associationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!receipt) {
        throw new AppError(404, 'RECEIPT_NOT_FOUND', 'El comprobante no existe en esta organización.')
      }

      if (receipt.status === FinancePaymentStatus.CONFIRMED) {
        return {
          alreadyConfirmed: true,
          receiptNumber: receipt.receiptNumber,
          amount: receipt.grossAmount,
        }
      }

      if (receipt.status !== FinancePaymentStatus.PENDING_VERIFICATION) {
        throw new AppError(
          409,
          'RECEIPT_NOT_CONFIRMABLE',
          `El comprobante no está pendiente de confirmación (estado: ${receipt.status}).`,
        )
      }

      receipt.status = FinancePaymentStatus.CONFIRMED
      receipt.confirmedBy = context.actorUserId
      receipt.confirmedAt = new Date()
      await manager.save(receipt)

      return {
        alreadyConfirmed: false,
        receiptNumber: receipt.receiptNumber,
        amount: receipt.grossAmount,
      }
    })

    if (!result.alreadyConfirmed) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'savings.contribution_confirmed',
        entitySchema: 'finance',
        entityTable: 'payment_receipts',
        entityId: receiptId,
        after: {
          receiptNumber: result.receiptNumber,
          amount: result.amount,
        },
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })
    }

    return this.getReceipt(receiptId, associationId)
  }

  async reverseContribution(
    receiptId: string,
    associationId: string,
    input: ReverseContributionInput,
    context: AuditContext,
  ): Promise<ContributionReceiptDto> {
    const result = await AppDataSource.transaction(async (manager) => {
      const fund = await getFundForUpdate(manager, associationId, 'savings')
      const accounts = await getFundAccounts(manager, fund)

      if (!accounts.memberCertificate) {
        throw new AppError(
          500,
          'FUND_NOT_CONFIGURED',
          'El fondo de ahorro no tiene la cuenta de certificados de aportación.',
        )
      }

      const receipt = await manager.findOne(PaymentReceipt, {
        where: { id: receiptId, associationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!receipt) {
        throw new AppError(404, 'RECEIPT_NOT_FOUND', 'El comprobante no existe en esta organización.')
      }

      if (receipt.status === FinancePaymentStatus.REVERSED) {
        throw new AppError(409, 'CONTRIBUTION_ALREADY_REVERSED', 'La aportación ya fue revertida.')
      }

      if (receipt.status !== FinancePaymentStatus.CONFIRMED) {
        throw new AppError(
          409,
          'RECEIPT_NOT_CONFIRMED',
          `El comprobante no está confirmado (estado: ${receipt.status}).`,
        )
      }

      if (!receipt.journalEntryId) {
        throw new AppError(
          409,
          'RECEIPT_WITHOUT_JOURNAL_ENTRY',
          'El comprobante no tiene un asiento contable asociado.',
        )
      }

      const allocation = await manager.findOne(PaymentAllocation, {
        where: { receiptId: receipt.id },
      })

      if (!allocation?.contributionDueId) {
        throw new AppError(
          409,
          'RECEIPT_NOT_REVERSIBLE',
          'El comprobante no corresponde a una aportación imputada a una obligación.',
        )
      }

      const due = await manager.findOne(ContributionDue, {
        where: { id: allocation.contributionDueId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!due) {
        throw new AppError(409, 'DUE_NOT_FOUND', 'La obligación asociada ya no existe.')
      }

      const amountCents = moneyToCents(receipt.grossAmount)
      const adminFeeCents = Math.min(
        amountCents,
        Math.max(moneyToCents(receipt.adminFeeAmount ?? '0.00'), 0),
      )
      const netCents = amountCents - adminFeeCents
      const certificateBalance = await memberBalanceForType(
        manager,
        receipt.memberId,
        'contribution_certificate',
      )
      const memberBalanceCents = moneyToCents(certificateBalance.balance)
      const fundCashCents = moneyToCents(await cashBalance(manager, accounts.cash.id))

      if (memberBalanceCents < netCents) {
        throw new AppError(
          422,
          'INSUFFICIENT_MEMBER_BALANCE',
          'El saldo del socio no cubre el reverso de la aportación.',
          [
            {
              field: 'amount',
              message: `Saldo del socio: ${centsToMoney(memberBalanceCents)}; reverso: ${centsToMoney(netCents)}.`,
            },
          ],
        )
      }

      if (fundCashCents < amountCents) {
        throw new AppError(
          422,
          'INSUFFICIENT_FUNDS',
          'La caja del fondo de ahorro no cubre el reverso de la aportación.',
          [
            {
              field: 'amount',
              message: `Caja disponible: ${centsToMoney(fundCashCents)}; reverso: ${centsToMoney(amountCents)}.`,
            },
          ],
        )
      }

      const bookedOn = defaultBookedOn(input.reversedAt)
      await assertPeriodOpen(manager, fund.id, bookedOn)

      const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)

      const { entry, lines } = await createJournalEntry(manager, {
        fundId: fund.id,
        entryNumber,
        bookedOn,
        description: `Reverso de aportación ${receipt.receiptNumber}`,
        sourceType: 'contribution_reversal',
        sourceId: receipt.id,
        reversalOfId: receipt.journalEntryId,
        createdBy: context.actorUserId ?? receipt.memberId,
        postedBy: context.actorUserId ?? receipt.memberId,
        lines: [
          ...(netCents > 0
            ? [
                {
                  accountId: accounts.memberCertificate.id,
                  memberId: receipt.memberId,
                  debitCents: netCents,
                  creditCents: 0,
                  note: input.reason,
                },
              ]
            : []),
          ...(adminFeeCents > 0
            ? [
                {
                  accountId: accounts.income.id,
                  memberId: receipt.memberId,
                  debitCents: adminFeeCents,
                  creditCents: 0,
                  note: 'Reverso gasto administrativo ahorro mensual',
                },
              ]
            : []),
          {
            accountId: accounts.cash.id,
            memberId: receipt.memberId,
            debitCents: 0,
            creditCents: amountCents,
            note: input.reason,
          },
        ],
      })

      const debitLine = lines.find(
        (line) =>
          line.accountId === accounts.memberCertificate?.id &&
          moneyToCents(line.debit) > 0,
      )

      const savingsRows = await manager.query<Array<{ id: string; savings_account_id: string }>>(
        `SELECT entry.id, entry.savings_account_id
           FROM savings.savings_entries entry
          WHERE entry.payment_allocation_id = $1
          LIMIT 1`,
        [allocation.id],
      )

      if (!savingsRows[0]) {
        throw new AppError(
          409,
          'SAVINGS_ENTRY_NOT_FOUND',
          'No se encontró el movimiento de ahorro original para revertir.',
        )
      }

      await manager.save(
        manager.create(SavingsEntry, {
          savingsAccountId: savingsRows[0].savings_account_id,
          paymentAllocationId: null,
          journalLineId: debitLine?.id ?? null,
          movementType: 'contribution_reversal',
          signedAmount: centsToMoney(-netCents),
          valueDate: bookedOn,
          recognizedAt: new Date(),
          note: input.reason,
        }),
      )

      const paidCents = Math.max(moneyToCents(due.paidAmount) - amountCents, 0)
      const expectedCents = moneyToCents(due.expectedAmount)

      due.paidAmount = centsToMoney(paidCents)
      due.status =
        paidCents <= 0
          ? SavingsDueStatus.PENDING
          : paidCents >= expectedCents
            ? SavingsDueStatus.PAID
            : SavingsDueStatus.PARTIAL

      await manager.save(due)

      receipt.status = FinancePaymentStatus.REVERSED
      await manager.save(receipt)

      return {
        receiptId: receipt.id,
        receiptNumber: receipt.receiptNumber,
        amount: centsToMoney(amountCents),
        journalEntryId: entry.id,
        journalEntryNumber: entryNumber,
        memberId: receipt.memberId,
        dueId: due.id,
        duePaid: due.paidAmount,
        dueStatus: due.status,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'savings.contribution_reversed',
      entitySchema: 'finance',
      entityTable: 'payment_receipts',
      entityId: result.receiptId,
      after: {
        receiptNumber: result.receiptNumber,
        amount: result.amount,
        reversalJournalEntryId: result.journalEntryId,
        reversalJournalEntryNumber: result.journalEntryNumber,
        memberId: result.memberId,
        dueId: result.dueId,
        duePaidAmount: result.duePaid,
        dueStatus: result.dueStatus,
      },
      reason: input.reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return this.getReceipt(result.receiptId, associationId)
  }

  private async activePlan(
    manager: EntityManager,
    associationId: string,
    onDate: string,
  ): Promise<ContributionPlan | null> {
    return manager
      .createQueryBuilder(ContributionPlan, 'plan')
      .where('plan.association_id = :associationId', { associationId })
      .andWhere("plan.status = 'active'")
      .andWhere('plan.effective_from <= :onDate', { onDate })
      .andWhere('(plan.effective_to IS NULL OR plan.effective_to >= :onDate)', { onDate })
      .orderBy('plan.effective_from', 'DESC')
      .getOne()
  }

  private async getOrCreateSavingsAccount(
    manager: EntityManager,
    memberId: string,
    plan: ContributionPlan | null,
    accountType: SavingsAccountType,
  ): Promise<MemberSavingsAccount> {
    const rows = await manager.query<Array<{ id: string }>>(
      `SELECT id
         FROM savings.member_savings_accounts
        WHERE member_id = $1
          AND account_type = $2
          AND status = 'active'
        ORDER BY opened_on DESC
        LIMIT 1
        FOR UPDATE`,
      [memberId, accountType],
    )

    if (rows[0]) {
      const existing = await manager.findOne(MemberSavingsAccount, {
        where: { id: rows[0].id },
      })

      if (existing) return existing
    }

    return manager.save(
      manager.create(MemberSavingsAccount, {
        memberId,
        planId: accountType === 'voluntary_credit_fund' ? null : plan?.id ?? null,
        accountType,
        openedOn: todayIso(),
        closedOn: null,
        status: 'active',
      }),
    )
  }
}

export const savingsService = new SavingsService()
