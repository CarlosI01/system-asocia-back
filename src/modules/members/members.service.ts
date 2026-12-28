import { createHash, randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import { Brackets, In, type EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import { env } from '../../config/env'
import { logger } from '../../config/logger'
import {
  ContributionDue,
  ContributionMissEvent,
  ContributionPlan,
  Member,
  MemberDocument,
  MemberStatusEvent,
  PasswordCredential,
  PaymentReceipt,
  Person,
  PersonContact,
  Role,
  User,
  UserRoleAssignment,
} from '../../entities'
import {
  AuthUserStatus,
  CoreMemberStatus,
  CreditInstallmentStatus,
  FinancePaymentStatus,
  InsuranceCoverageStatus,
  SavingsDueStatus,
} from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { decryptPii, encryptPii, hmacHex, normalizeEmail } from '../../utils/crypto'
import { auditService } from '../audit/audit.service'
import type { AuditContext } from '../audit/audit.context'
import { findMemberIdForUser } from '../authorization/authorization.service'
import { configurationService } from '../configuration/configuration.service'
import { currentPeriod, medioPagoFor } from '../finance/finance.constants'
import { getFundForUpdate, memberFundBalances, nextReceiptNumber } from '../finance/ledger.service'
import { initialContributionConfig } from './initial-contribution'
import {
  documentNumberError,
  normalizeDocumentNumber,
  normalizeIdentityType,
} from './member-identity'
import type {
  ChangeMemberStatusInput,
  ContactKind,
  CreateMemberInput,
  ListMembersQuery,
  UpdateMemberInput,
  UploadMemberDocumentInput,
} from './members.schema'

const STATUS_TRANSITIONS: Record<CoreMemberStatus, CoreMemberStatus[]> = {
  [CoreMemberStatus.PENDING]: [
    CoreMemberStatus.ACTIVE,
    CoreMemberStatus.WARNING,
    CoreMemberStatus.SUSPENDED,
    CoreMemberStatus.WITHDRAWN,
  ],
  [CoreMemberStatus.ACTIVE]: [
    CoreMemberStatus.PENDING,
    CoreMemberStatus.WARNING,
    CoreMemberStatus.SUSPENDED,
    CoreMemberStatus.WITHDRAWN,
    CoreMemberStatus.DECEASED,
  ],
  [CoreMemberStatus.WARNING]: [
    CoreMemberStatus.ACTIVE,
    CoreMemberStatus.SUSPENDED,
    CoreMemberStatus.WITHDRAWN,
    CoreMemberStatus.DECEASED,
  ],
  [CoreMemberStatus.SUSPENDED]: [
    CoreMemberStatus.ACTIVE,
    CoreMemberStatus.WARNING,
    CoreMemberStatus.WITHDRAWN,
    CoreMemberStatus.DECEASED,
  ],
  [CoreMemberStatus.WITHDRAWN]: [CoreMemberStatus.ACTIVE],
  [CoreMemberStatus.DECEASED]: [],
  [CoreMemberStatus.INACTIVO_LIQUIDADO]: [],
}

const TERMINAL_STATUSES = new Set<CoreMemberStatus>([
  CoreMemberStatus.WITHDRAWN,
  CoreMemberStatus.DECEASED,
  CoreMemberStatus.INACTIVO_LIQUIDADO,
])

function assertStatusTransition(from: CoreMemberStatus, to: CoreMemberStatus): void {
  const allowed = STATUS_TRANSITIONS[from] ?? []

  if (!allowed.includes(to)) {
    throw new AppError(
      422,
      'INVALID_STATUS_TRANSITION',
      `No se puede cambiar el estado de membresía de "${from}" a "${to}".`,
      [
        {
          field: 'status',
          message: `Transiciones permitidas desde "${from}": ${allowed.join(', ') || 'ninguna'}.`,
        },
      ],
    )
  }
}

const DOCUMENT_STORAGE_ROOT =
  process.env.MEMBER_DOCUMENTS_DIR?.trim() ||
  path.join(process.cwd(), 'storage', 'member-documents')
const MAX_DOCUMENT_BYTES = 700 * 1024

/** Directorio raíz de cargas administrativas (por defecto `backend/uploads`). */
const UPLOADS_ROOT = path.resolve(
  process.env.UPLOADS_ROOT?.trim() || path.join(process.cwd(), 'uploads'),
)
/** Ruta física exigida para el PDF de la cédula: `/uploads/socios/cedulas/`. */
const CEDULA_STORAGE_ROOT = path.join(UPLOADS_ROOT, 'socios', 'cedulas')
const MAX_CEDULA_PDF_BYTES = 5 * 1024 * 1024
const MAX_PLANILLA_LUZ_BYTES = 5 * 1024 * 1024

const PLANILLA_LUZ_MIME_TYPES: Record<string, readonly string[]> = {
  'application/pdf': ['.pdf'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
}

type DocumentFileRow = {
  id: string
  document_type: string
  file_id: string
  original_filename: string
  content_type: string
  byte_size: string
  classification: string | null
  object_key: string
  created_at: string | null
}

const SORT_EXPRESSIONS: Record<string, string> = {
  joinedOn: 'member.joinedOn',
  name: 'person.givenNames',
  memberCode: 'member.memberCode',
  status: 'member.status',
  createdAt: 'member.createdAt',
}

type ContactSpec = {
  kind: ContactKind
  value: string
  isPrimary: boolean
  replacePrimary: boolean
}

type PersonNames = {
  givenNames: string
  familyNames: string
}

type SavingsAccountRow = {
  accounts: number
  active_accounts: number
}

type DueSummaryRow = {
  expected: string
  paid: string
  pending_amount: string
  pending_dues: number
  overdue_dues: number
}

type LoanSummaryRow = {
  total: number
  active: number
  overdue: number
  active_or_approved: number
  principal_outstanding: string
  interest_outstanding: string
}

type CountRow = {
  count: number
}

type CoverageSummaryRow = {
  total: number
  active: number
}

export type MemberContactDto = {
  id: string
  kind: string
  value: string | null
  isPrimary: boolean
  verifiedAt: string | null
  createdAt: string | null
}

export type MemberStatusHistoryDto = {
  id: string
  fromStatus: CoreMemberStatus | null
  toStatus: CoreMemberStatus
  reason: string
  effectiveOn: string
  recordedAt: string | null
  note: string | null
  contributionMissesAtDecision: number | null
  decidedBy: string | null
  decidedByName: string | null
}

export type MemberDocumentDto = {
  id: string
  documentType: string
  fileId: string
  fileName: string | null
  contentType: string | null
  byteSize: string | null
  classification: string | null
  createdAt: string | null
}

export type MemberCedulaPdfDto = {
  fileName: string
  /** Ruta relativa almacenada en `core.members.cedula_pdf_path`. */
  storagePath: string
  /** URL autenticada del endpoint que sirve el PDF. */
  url: string
  size: string | null
  uploadedAt: string | null
}

export type UploadCedulaPdfInput = {
  buffer: Buffer
  originalName: string
  contentType: string
  size: number
}

export type UploadPlanillaLuzInput = UploadCedulaPdfInput

export type MemberBeneficiaryDto = {
  fullName: string
  identityNumber: string | null
  relationship: string | null
  phone: string | null
  updatedAt: string | null
}

export type MemberListItem = {
  id: string
  memberCode: string
  name: string
  givenNames: string
  familyNames: string
  status: CoreMemberStatus
  joinedOn: string
  statusSince: string
  endedOn: string | null
  identityType: string | null
  identityLast4: string | null
  primaryEmail: string | null
  primaryPhone: string | null
  version: number
  createdAt: string | null
  updatedAt: string | null
}

export type MemberDetailDto = {
  member: {
    id: string
    associationId: string
    memberCode: string
    joinedOn: string
    status: CoreMemberStatus
    statusSince: string
    endedOn: string | null
    recommendedByMemberId: string | null
    recommendedBy: {
      memberId: string
      memberCode: string
      name: string
    } | null
    isSocio15Septiembre: boolean | null
    representedByMemberId: string | null
    representedBy: {
      memberId: string
      memberCode: string
      name: string
      identityType: string | null
      identityNumber: string | null
      identityLast4: string | null
    } | null
    authorizationAccepted: boolean
    termsAccepted: boolean
    authorizationAcceptedAt: string | null
    version: number
    createdAt: string | null
    updatedAt: string | null
  }
  person: {
    id: string
    givenNames: string
    familyNames: string
    name: string
    birthDate: string | null
    birthPlace: string | null
    nationality: string | null
    occupation: string | null
    identityType: string | null
    identityNumber: string | null
    identityLast4: string | null
    addressLine: string | null
    city: string | null
    province: string | null
    createdAt: string | null
    updatedAt: string | null
  }
  contacts: MemberContactDto[]
  membership: {
    monthsAsMember: number
    missedContributions: number
    statusHistoryCount: number
    lastStatusChangeAt: string | null
  }
  financial: {
    savings: {
      accounts: number
      activeAccounts: number
      balance: string
      balances: {
        contributionCertificate: string
        ordinarySavings: string
        voluntaryCreditFund: string
        total: string
        blocked: string
        available: string
      }
      expectedDues: string
      paidDues: string
      pendingAmount: string
      pendingDues: number
      overdueDues: number
    }
    loans: {
      total: number
      active: number
      overdue: number
      /** Créditos aprobados, desembolsados o activos (incluye mora). */
      activeOrApproved: number
      principalOutstanding: string
      interestOutstanding: string
      totalOutstanding: string
      overdueInstallments: number
    }
    insurance: {
      totalCoverages: number
      activeCoverages: number
    }
  }
  statusHistory: MemberStatusHistoryDto[]
  documents: MemberDocumentDto[]
  beneficiary: MemberBeneficiaryDto | null
  planillaLuz: MemberDocumentDto | null
  /** Aportación Inicial como pago único. */
  initialContribution: {
    id: string
    receiptNumber: string
    paymentDate: string
    totalAmount: string
    insuranceAmount: string
    netAmount: string
    method: string
    externalReference: string | null
    createdAt: string | null
  } | null
  /** PDF de la cédula de identidad cargado desde el Panel Administrativo. */
  cedulaPdf: MemberCedulaPdfDto | null
  user: {
    id: string
    username: string
    email: string
    status: string
    mustChangePassword: boolean
  } | null
}

export type MemberSavingsHistoryItem = {
  id: string
  date: string
  type: string
  /** Monto acreditado neto (ahorro neto). */
  amount: string
  netAmount: string
  grossAmount: string | null
  adminFee: string
  description: string | null
  reference: string | null
}

export type MemberSavingsHistoryDto = {
  summary: {
    initialContributionAmount: string
    initialContributionDate: string | null
    totalSavings: string
    movementsCount: number
  }
  movements: MemberSavingsHistoryItem[]
}

export type MemberInitialCredentials = {
  username: string
  temporaryPassword: string
  mustChangePassword: true
  loginKind: 'identity' | 'email' | 'memberCode'
}

export type CreateMemberResult = MemberDetailDto & {
  initialCredentials: MemberInitialCredentials
}

export type MemberStatusChangeResult = {
  memberId: string
  memberCode: string
  previousStatus: CoreMemberStatus
  status: CoreMemberStatus
  statusSince: string
  endedOn: string | null
  effectiveOn: string
  statusEvent: {
    id: string
    fromStatus: CoreMemberStatus | null
    toStatus: CoreMemberStatus
    reason: string
    note: string | null
    contributionMissesAtDecision: number | null
    decidedBy: string | null
    recordedAt: string | null
  }
}

export type MemberListResult = {
  data: MemberListItem[]
  meta: {
    page: number
    limit: number
    total: number
    totalPages: number
  }
}

function fullName(person: Pick<Person, 'givenNames' | 'familyNames'>): string {
  return `${person.givenNames} ${person.familyNames}`.trim()
}

function splitFullName(value: string): PersonNames {
  const parts = value.trim().split(/\s+/).filter(Boolean)

  if (parts.length === 0) return { givenNames: 'Socio', familyNames: '' }
  if (parts.length === 1) return { givenNames: parts[0] ?? 'Socio', familyNames: '' }

  return {
    givenNames: parts.slice(0, -1).join(' '),
    familyNames: parts[parts.length - 1] ?? '',
  }
}

function normalizeIdentity(value: string): string {
  return value.trim().toUpperCase().replace(/[\s.\-]/g, '')
}

/** Contraseña temporal con mayúscula, minúsculas, dígitos y símbolo. */
function generateTemporaryPassword(): string {
  const token = randomBytes(6).toString('hex')
  const symbols = ['!', '#', '$', '%']
  const symbol = symbols[randomBytes(1)[0]! % symbols.length] ?? '!'
  return `Asocia${token}${symbol}`
}

function safeUsername(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._@-]/g, '')
      .slice(0, 80) || 'socio'
  )
}

function normalizePhone(value: string): string {
  return value.trim().replace(/[^\d+]/g, '')
}

function normalizeAddress(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase()
}

function optionalTextOrNull(value: string): string | null {
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function isValidPlanillaLuzSignature(contentType: string, buffer: Buffer): boolean {
  if (contentType === 'application/pdf') {
    return buffer.subarray(0, 5).toString('latin1') === '%PDF-'
  }
  if (contentType === 'image/jpeg') {
    return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff
  }
  if (contentType === 'image/png') {
    return (
      buffer.length >= 8 &&
      buffer
        .subarray(0, 8)
        .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    )
  }
  if (contentType === 'image/webp') {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
      buffer.subarray(8, 12).toString('latin1') === 'WEBP'
    )
  }
  return false
}

function normalizeContactValue(kind: ContactKind, value: string): string {
  if (kind === 'email') return normalizeEmail(value)
  if (kind === 'phone' || kind === 'mobile') return normalizePhone(value)
  if (kind === 'address') return normalizeAddress(value)
  return value.trim()
}

function storedContactValue(kind: ContactKind, value: string): string {
  if (kind === 'email') return normalizeEmail(value)
  if (kind === 'address') return value.trim().replace(/\s+/g, ' ')
  return value.trim()
}

function searchHmacCandidates(term: string): string[] {
  const values = new Set<string>()
  const trimmed = term.trim()
  if (!trimmed) return []

  values.add(hmacHex(trimmed))
  values.add(hmacHex(trimmed.toLowerCase()))
  values.add(hmacHex(normalizeIdentity(trimmed)))
  values.add(hmacHex(normalizeEmail(trimmed)))
  values.add(hmacHex(normalizePhone(trimmed)))
  values.add(hmacHex(normalizeAddress(trimmed)))

  return [...values].filter(Boolean)
}

function escapeLike(value: string): string {
  return value.replace(/([\\%_])/g, '\\$1')
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function dateAtStart(value: string): Date {
  return new Date(`${value}T00:00:00.000Z`)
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

function toInt(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
}

function toMoney(value: unknown): string {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed.toFixed(2) : '0.00'
}

function monthsBetween(start: string, end = new Date()): number {
  const [year, month, day] = dateOnly(start).split('-').map(Number)

  if (!year || !month || !day) return 0

  let months = (end.getUTCFullYear() - year) * 12 + (end.getUTCMonth() + 1 - month)

  if (end.getUTCDate() < day) months -= 1

  return Math.max(months, 0)
}

function safeDecrypt(payload: Buffer | null | undefined): string | null {
  if (!payload) return null

  try {
    return decryptPii(payload)
  } catch (error) {
    logger.warn({ err: error }, 'member_pii_decrypt_failed')
    return null
  }
}

class MembersService {
  private members() {
    return AppDataSource.getRepository(Member)
  }

  async list(associationId: string, query: ListMembersQuery): Promise<MemberListResult> {
    const qb = this.members()
      .createQueryBuilder('member')
      .innerJoinAndSelect('member.person', 'person')
      .where('member.association_id = :associationId', { associationId })

    if (query.status) {
      qb.andWhere('member.status = :status', { status: query.status })
    }

    if (query.search) {
      const pattern = `%${escapeLike(query.search)}%`
      const hmacs = searchHmacCandidates(query.search)

      qb.andWhere(
        new Brackets((where) => {
          where
            .where('member.member_code ILIKE :pattern', { pattern })
            .orWhere('person.given_names ILIKE :pattern', { pattern })
            .orWhere('person.family_names ILIKE :pattern', { pattern })
            .orWhere("(person.given_names || ' ' || person.family_names) ILIKE :pattern", {
              pattern,
            })
            .orWhere('person.identity_lookup_hmac IN (:...hmacs)', { hmacs })
            .orWhere(
              `EXISTS (
                SELECT 1 FROM core.person_contacts contact
                WHERE contact.person_id = person.id
                  AND contact.lookup_hmac IN (:...hmacs)
              )`,
              { hmacs },
            )
        }),
      )
    }

    const [sortField = 'joinedOn', sortDirection = 'desc'] = query.sort.split(':')
    const direction = sortDirection === 'asc' ? 'ASC' : 'DESC'

    qb.orderBy(SORT_EXPRESSIONS[sortField] ?? 'member.joinedOn', direction)

    if (sortField === 'name') {
      qb.addOrderBy('person.familyNames', direction)
    }

    qb.addOrderBy('member.memberCode', 'ASC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)

    const [members, total] = await qb.getManyAndCount()
    const contactsByPerson = await this.contactsByPerson(members.map((member) => member.personId))

    const data = members.map((member): MemberListItem => {
      const contacts = contactsByPerson.get(member.personId) ?? []
      const email = this.primaryContact(contacts, 'email')
      const phone =
        this.primaryContact(contacts, 'phone') ?? this.primaryContact(contacts, 'mobile')

      return {
        id: member.id,
        memberCode: member.memberCode,
        name: fullName(member.person),
        givenNames: member.person.givenNames,
        familyNames: member.person.familyNames,
        status: member.status,
        joinedOn: dateOnly(member.joinedOn),
        statusSince: isoDateTime(member.statusSince) ?? '',
        endedOn: member.endedOn ? dateOnly(member.endedOn) : null,
        identityType: member.person.identityType,
        identityLast4: member.person.identityLast4,
        primaryEmail: email ? safeDecrypt(email.valueCiphertext) : null,
        primaryPhone: phone ? safeDecrypt(phone.valueCiphertext) : null,
        version: member.version,
        createdAt: isoDateTime(member.createdAt),
        updatedAt: isoDateTime(member.updatedAt),
      }
    })

    return {
      data,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    }
  }

  async getDetail(memberId: string, associationId: string): Promise<MemberDetailDto> {
    const member = await this.members().findOne({
      where: { id: memberId, associationId },
      relations: {
        person: true,
        recommendedBy: { person: true },
        representedBy: { person: true },
      },
    })

    if (!member) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    const [
      contacts,
      statusHistory,
      documents,
      beneficiaryRows,
      user,
      financial,
      missedContributions,
      initialContributionRows,
    ] = await Promise.all([
      AppDataSource.getRepository(PersonContact).find({
        where: { personId: member.personId },
        order: { isPrimary: 'DESC', createdAt: 'ASC' },
      }),
      AppDataSource.getRepository(MemberStatusEvent).find({
        where: { memberId },
        relations: { decidedUser: { person: true } },
        order: { recordedAt: 'DESC' },
      }),
      AppDataSource.getRepository(MemberDocument).find({
        where: { memberId },
        relations: { file: true },
        order: { createdAt: 'DESC' },
      }),
      AppDataSource.query<
        Array<{
          full_name: string
          identity_ciphertext: Buffer | null
          relationship: string | null
          phone: string | null
          updated_at: string | Date | null
        }>
      >(
        `SELECT full_name,
                identity_ciphertext,
                relationship,
                phone,
                updated_at
           FROM core.member_beneficiaries
          WHERE member_id = $1
          LIMIT 1`,
        [memberId],
      ),
      AppDataSource.getRepository(User).findOne({ where: { personId: member.personId } }),
      this.financialSummary(memberId),
      AppDataSource.getRepository(ContributionMissEvent).count({
        where: { memberId, isCounted: true },
      }),
      AppDataSource.query<
        Array<{
          id: string
          receipt_number: string
          payment_date: string | Date
          total_amount: string
          insurance_amount: string
          net_amount: string
          payment_method: string
          external_reference: string | null
          created_at: string | Date | null
        }>
      >(
        `SELECT id,
                receipt_number,
                payment_date,
                total_amount::text AS total_amount,
                insurance_amount::text AS insurance_amount,
                net_amount::text AS net_amount,
                payment_method,
                external_reference,
                created_at
           FROM finance.member_initial_contributions
          WHERE member_id = $1
          ORDER BY created_at DESC
          LIMIT 1`,
        [memberId],
      ),
    ])

    const initialContributionRow = initialContributionRows[0]

    const userCredential = user
      ? await AppDataSource.getRepository(PasswordCredential).findOne({
          where: { userId: user.id },
        })
      : null

    const statusHistoryDto = statusHistory.map((event): MemberStatusHistoryDto => ({
      id: event.id,
      fromStatus: event.fromStatus,
      toStatus: event.toStatus,
      reason: event.reason,
      effectiveOn: dateOnly(event.effectiveOn),
      recordedAt: isoDateTime(event.recordedAt),
      note: event.note,
      contributionMissesAtDecision: event.contributionMissesAtDecision,
      decidedBy: event.decidedBy,
      decidedByName: event.decidedUser
        ? event.decidedUser.person
          ? fullName(event.decidedUser.person)
          : event.decidedUser.username
        : null,
    }))

    const documentDtos = documents
      .filter((document) => !document.file?.deletedAt)
      .map((document): MemberDocumentDto => ({
        id: document.id,
        documentType: document.documentType,
        fileId: document.fileId,
        fileName: document.file?.originalFilename ?? null,
        contentType: document.file?.contentType ?? null,
        byteSize: document.file?.byteSize ?? null,
        classification: document.file?.classification ?? null,
        createdAt: isoDateTime(document.createdAt),
      }))

    const beneficiaryRow = beneficiaryRows[0]
    const beneficiary: MemberBeneficiaryDto | null = beneficiaryRow
      ? {
          fullName: beneficiaryRow.full_name,
          identityNumber: safeDecrypt(beneficiaryRow.identity_ciphertext),
          relationship: beneficiaryRow.relationship,
          phone: beneficiaryRow.phone ?? null,
          updatedAt: isoDateTime(beneficiaryRow.updated_at),
        }
      : null

    return {
      member: {
        id: member.id,
        associationId: member.associationId,
        memberCode: member.memberCode,
        joinedOn: dateOnly(member.joinedOn),
        status: member.status,
        statusSince: isoDateTime(member.statusSince) ?? '',
        endedOn: member.endedOn ? dateOnly(member.endedOn) : null,
        recommendedByMemberId: member.recommendedByMemberId,
        recommendedBy: member.recommendedBy
          ? {
              memberId: member.recommendedBy.id,
              memberCode: member.recommendedBy.memberCode,
              name: fullName(member.recommendedBy.person),
            }
          : null,
        isSocio15Septiembre: member.isSocio15Septiembre,
        representedByMemberId: member.representedByMemberId,
        representedBy: member.representedBy
          ? {
              memberId: member.representedBy.id,
              memberCode: member.representedBy.memberCode,
              name: fullName(member.representedBy.person),
              identityType: member.representedBy.person.identityType,
              identityNumber: safeDecrypt(member.representedBy.person.identityCiphertext),
              identityLast4: member.representedBy.person.identityLast4,
            }
          : null,
        authorizationAccepted: Boolean(member.authorizationAccepted),
        termsAccepted: Boolean(member.termsAccepted),
        authorizationAcceptedAt: isoDateTime(member.authorizationAcceptedAt),
        version: member.version,
        createdAt: isoDateTime(member.createdAt),
        updatedAt: isoDateTime(member.updatedAt),
      },
      person: {
        id: member.person.id,
        givenNames: member.person.givenNames,
        familyNames: member.person.familyNames,
        name: fullName(member.person),
        birthDate: member.person.birthDate ? dateOnly(member.person.birthDate) : null,
        birthPlace: member.person.birthPlace ?? null,
        nationality: member.person.nationality ?? null,
        occupation: member.person.occupation ?? null,
        identityType: member.person.identityType,
        identityNumber: safeDecrypt(member.person.identityCiphertext),
        identityLast4: member.person.identityLast4,
        addressLine: member.person.addressLine ?? null,
        city: member.person.city ?? null,
        province: member.person.province ?? null,
        createdAt: isoDateTime(member.person.createdAt),
        updatedAt: isoDateTime(member.person.updatedAt),
      },
      contacts: contacts.map((contact): MemberContactDto => ({
        id: contact.id,
        kind: contact.kind,
        value: safeDecrypt(contact.valueCiphertext),
        isPrimary: contact.isPrimary,
        verifiedAt: isoDateTime(contact.verifiedAt),
        createdAt: isoDateTime(contact.createdAt),
      })),
      membership: {
        monthsAsMember: monthsBetween(member.joinedOn),
        missedContributions,
        statusHistoryCount: statusHistoryDto.length,
        lastStatusChangeAt:
          statusHistoryDto[0]?.recordedAt ?? isoDateTime(member.statusSince),
      },
      financial,
      statusHistory: statusHistoryDto,
      initialContribution: initialContributionRow
        ? {
            id: initialContributionRow.id,
            receiptNumber: initialContributionRow.receipt_number,
            paymentDate: dateOnly(initialContributionRow.payment_date),
            totalAmount: toMoney(initialContributionRow.total_amount),
            insuranceAmount: toMoney(initialContributionRow.insurance_amount),
            netAmount: toMoney(initialContributionRow.net_amount),
            method: initialContributionRow.payment_method,
            externalReference: initialContributionRow.external_reference,
            createdAt: isoDateTime(initialContributionRow.created_at),
          }
        : null,
      documents: documentDtos,
      beneficiary,
      planillaLuz:
        documentDtos.find((document) => document.documentType === 'planilla_luz') ?? null,
      cedulaPdf: member.cedulaPdfPath
        ? {
            fileName: member.cedulaPdfName ?? 'cedula-identidad.pdf',
            storagePath: member.cedulaPdfPath,
            url: `${env.API_PREFIX}/members/${member.id}/cedula-pdf`,
            size: member.cedulaPdfSize ?? null,
            uploadedAt: isoDateTime(member.cedulaPdfUploadedAt),
          }
        : null,
      user: user
        ? {
            id: user.id,
            username: user.username,
            email: user.emailNormalized ?? '',
            status: user.status,
            mustChangePassword: userCredential?.mustReset ?? false,
          }
        : null,
    }
  }

  async getSavingsHistory(
    memberId: string,
    associationId: string,
  ): Promise<MemberSavingsHistoryDto> {
    const memberRows = await AppDataSource.query<Array<{ id: string }>>(
      `SELECT id
         FROM core.members
        WHERE id = $1
          AND association_id = $2`,
      [memberId, associationId],
    )

    if (!memberRows[0]) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    const [initialRows, movementRows] = await Promise.all([
      AppDataSource.query<
        Array<{
          id: string
          receipt_number: string
          payment_date: string | Date
          total_amount: string
        }>
      >(
        `SELECT id,
                receipt_number,
                payment_date,
                total_amount::text AS total_amount
           FROM finance.member_initial_contributions
          WHERE member_id = $1
            AND association_id = $2
          ORDER BY created_at DESC
          LIMIT 1`,
        [memberId, associationId],
      ),
      AppDataSource.query<
        Array<{
          id: string
          movement_type: string
          signed_amount: string
          value_date: string | Date
          description: string | null
          reference: string | null
          gross_amount: string | null
          admin_fee_amount: string | null
        }>
      >(
        `SELECT entry.id,
                entry.movement_type,
                entry.signed_amount::text AS signed_amount,
                entry.value_date,
                COALESCE(entry.note, journal.description) AS description,
                COALESCE(receipt.receipt_number, journal.entry_number) AS reference,
                receipt.gross_amount::text AS gross_amount,
                receipt.admin_fee_amount::text AS admin_fee_amount
           FROM savings.savings_entries entry
           INNER JOIN savings.member_savings_accounts account
             ON account.id = entry.savings_account_id
           LEFT JOIN finance.journal_lines line
             ON line.id = entry.journal_line_id
           LEFT JOIN finance.journal_entries journal
             ON journal.id = line.journal_entry_id
           LEFT JOIN finance.payment_receipts receipt
             ON receipt.journal_entry_id = journal.id
            AND receipt.member_id = account.member_id
          WHERE account.member_id = $1
            AND account.account_type IN ('contribution_certificate', 'ordinary_savings')
          ORDER BY entry.value_date DESC, entry.recognized_at DESC, entry.id DESC`,
        [memberId],
      ),
    ])

    const initialRow = initialRows[0]
    const movements: MemberSavingsHistoryItem[] = movementRows.map((row) => ({
      id: row.id,
      date: dateOnly(row.value_date),
      type: row.movement_type,
      amount: toMoney(row.signed_amount),
      netAmount: toMoney(row.signed_amount),
      grossAmount: row.gross_amount ? toMoney(row.gross_amount) : null,
      adminFee: toMoney(row.admin_fee_amount ?? '0.00'),
      description: row.description,
      reference: row.reference,
    }))

    if (initialRow) {
      movements.push({
        id: `initial-${initialRow.id}`,
        date: dateOnly(initialRow.payment_date),
        type: 'initial_contribution',
        amount: toMoney(initialRow.total_amount),
        netAmount: toMoney(initialRow.total_amount),
        grossAmount: toMoney(initialRow.total_amount),
        adminFee: '0.00',
        description: 'Aporte inicial',
        reference: initialRow.receipt_number,
      })
    }

    movements.sort((left, right) => right.date.localeCompare(left.date))

    const totalSavings = movements.reduce(
      (sum, movement) => sum + Number(movement.amount || 0),
      0,
    )

    return {
      summary: {
        initialContributionAmount: initialRow ? toMoney(initialRow.total_amount) : '0.00',
        initialContributionDate: initialRow ? dateOnly(initialRow.payment_date) : null,
        totalSavings: toMoney(totalSavings),
        movementsCount: movements.length,
      },
      movements,
    }
  }

  async getDetailForUser(userId: string, associationId: string): Promise<MemberDetailDto> {
    const memberId = await findMemberIdForUser(userId, associationId)

    if (!memberId) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El usuario no tiene un socio vinculado.')
    }

    return this.getDetail(memberId, associationId)
  }

  async create(
    associationId: string,
    input: CreateMemberInput,
    context: AuditContext,
  ): Promise<CreateMemberResult> {
    const created = await AppDataSource.transaction(async (manager) => {
      const associations = await manager.query<Array<{ id: string }>>(
        'SELECT id FROM core.associations WHERE id = $1 FOR UPDATE',
        [associationId],
      )

      if (associations.length === 0) {
        throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'La organización no existe.')
      }

      const recommendedByMemberId = await this.resolveRecommender(
        manager,
        associationId,
        input.recommendedByMemberId,
      )

      const representedByMemberId = input.representedByMemberId
        ? await this.resolveRepresentative(
            manager,
            associationId,
            input.representedByMemberId,
          )
        : null

      const person = await this.resolvePersonForCreate(manager, associationId, input)
      const contactSpecs = this.contactSpecsFrom(input)

      await this.upsertContacts(manager, associationId, person.id, contactSpecs, {
        replacePrimary: true,
      })

      const status = input.status ?? CoreMemberStatus.ACTIVE
      const joinedOn = input.joinedOn ?? todayIso()
      const memberCode = await this.nextMemberCode(manager, associationId)
      const acceptedNow = new Date()

      const member = manager.create(Member, {
        associationId,
        personId: person.id,
        memberCode,
        joinedOn,
        status,
        statusSince: dateAtStart(joinedOn),
        endedOn: TERMINAL_STATUSES.has(status) ? joinedOn : null,
        recommendedByMemberId,
        isSocio15Septiembre: input.isSocio15Septiembre ?? null,
        representedByMemberId,
        authorizationAccepted: input.authorizationAccepted ?? false,
        termsAccepted: input.termsAccepted ?? false,
        authorizationAcceptedAt:
          input.authorizationAccepted || input.termsAccepted ? acceptedNow : null,
      })

      await manager.save(member)

      if (input.beneficiary) {
        await this.saveBeneficiary(manager, member.id, input.beneficiary)
      }

      await manager.save(
        manager.create(MemberStatusEvent, {
          memberId: member.id,
          fromStatus: null,
          toStatus: status,
          reason: input.reason?.trim() || 'Alta de socio',
          contributionMissesAtDecision: null,
          effectiveOn: joinedOn,
          decidedBy: context.actorUserId,
          recordedAt: new Date(),
          note: input.note ?? null,
        }),
      )

      // Cuentas base del socio según la estructura vigente de ASOCIA:
      // Certificados de Aportación, Ahorro Ordinario y Ahorro Anual.
      const initialAccounts = await this.initializeBaseAccounts(
        manager,
        associationId,
        member.id,
        joinedOn,
      )

      // Aportación Inicial: pago único con montos fijos definidos por el servidor.
      const initialContribution = await this.recordInitialContribution(
        manager,
        associationId,
        member.id,
        joinedOn,
        input,
        context,
      )

      // Ahorro Mensual obligatorio: el socio activo queda con la obligacion
      // pendiente del periodo actual ademas de su Aporte Inicial.
      const currentDue =
        status === CoreMemberStatus.ACTIVE
          ? await this.ensureCurrentContributionDue(manager, associationId, member.id)
          : null

      const initialCredentials = await this.createPortalAccess(
        manager,
        associationId,
        member,
        person,
        input,
      )

      return {
        memberId: member.id,
        personId: person.id,
        memberCode: member.memberCode,
        status,
        joinedOn,
        recommendedByMemberId,
        representedByMemberId,
        isSocio15Septiembre: input.isSocio15Septiembre ?? null,
        contactKinds: [...new Set(contactSpecs.map((spec) => spec.kind))],
        initialAccounts,
        initialContribution,
        currentDue,
        initialCredentials,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'member.created',
      entitySchema: 'core',
      entityTable: 'members',
      entityId: created.memberId,
      after: {
        memberCode: created.memberCode,
        personId: created.personId,
        status: created.status,
        joinedOn: created.joinedOn,
        recommendedByMemberId: created.recommendedByMemberId,
        representedByMemberId: created.representedByMemberId,
        isSocio15Septiembre: created.isSocio15Septiembre,
        beneficiary: input.beneficiary
          ? {
              fullName: input.beneficiary.fullName,
              relationship: input.beneficiary.relationship ?? null,
              phone: input.beneficiary.phone ?? null,
            }
          : null,
        authorizationAccepted: input.authorizationAccepted ?? false,
        termsAccepted: input.termsAccepted ?? false,
        contactKinds: created.contactKinds,
        initialAccounts: created.initialAccounts,
        initialContribution: created.initialContribution,
        currentDue: created.currentDue,
        portalUsername: created.initialCredentials.username,
        mustChangePassword: true,
      },
      reason: input.reason ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return {
      ...(await this.getDetail(created.memberId, associationId)),
      initialCredentials: created.initialCredentials,
    }
  }

  async resetPortalAccess(
    memberId: string,
    associationId: string,
    context: AuditContext,
  ): Promise<MemberInitialCredentials> {
    const result = await AppDataSource.transaction(async (manager) => {
      const member = await manager.findOne(Member, {
        where: { id: memberId, associationId },
        relations: { person: true },
        lock: { mode: 'pessimistic_write' },
      })

      if (!member) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      if (member.status === CoreMemberStatus.DECEASED) {
        throw new AppError(
          409,
          'MEMBER_ACCESS_NOT_AVAILABLE',
          'No se puede restablecer el acceso de un socio fallecido.',
        )
      }

      const identityNumber = safeDecrypt(member.person.identityCiphertext) ?? undefined
      const credentials = await this.createPortalAccess(
        manager,
        associationId,
        member,
        member.person,
        { identityNumber },
      )

      return { credentials, memberCode: member.memberCode }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'member.portal_access_reset',
      entitySchema: 'core',
      entityTable: 'members',
      entityId: memberId,
      after: {
        memberCode: result.memberCode,
        portalUsername: result.credentials.username,
        mustChangePassword: true,
      },
      reason: 'Restablecimiento de acceso al Portal de Socios',
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return result.credentials
  }

  async update(
    memberId: string,
    associationId: string,
    input: UpdateMemberInput,
    context: AuditContext,
  ): Promise<MemberDetailDto> {
    const snapshots = await AppDataSource.transaction(async (manager) => {
      const member = await manager.findOne(Member, {
        where: { id: memberId, associationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!member) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      const person = await manager.findOne(Person, { where: { id: member.personId } })

      if (!person) {
        throw new AppError(404, 'PERSON_NOT_FOUND', 'La persona vinculada al socio no existe.')
      }

      member.person = person

      if (input.version !== undefined && input.version !== member.version) {
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          'El socio fue modificado por otra operación. Recargue la ficha e intente nuevamente.',
        )
      }

      const previousStatus = member.status
      const nextStatus = input.status ?? previousStatus
      const statusChanged = nextStatus !== previousStatus

      if (statusChanged) {
        assertStatusTransition(previousStatus, nextStatus)
      }

      const before = await this.auditSnapshot(manager, member)

      await this.applyPersonData(manager, member.person, input)

      const contactSpecs = this.contactSpecsFrom(input)
      await this.upsertContacts(manager, associationId, member.personId, contactSpecs, {
        replacePrimary: true,
      })

      let nextRepresentedByMemberId = member.representedByMemberId
      if (input.representedByMemberId !== undefined) {
        nextRepresentedByMemberId = await this.resolveRepresentative(
          manager,
          associationId,
          input.representedByMemberId,
          memberId,
        )
      }

      const nextIsSocio15Septiembre =
        input.isSocio15Septiembre !== undefined
          ? input.isSocio15Septiembre
          : member.isSocio15Septiembre
      const nextAuthorizationAccepted =
        input.authorizationAccepted ?? member.authorizationAccepted
      const nextTermsAccepted = input.termsAccepted ?? member.termsAccepted
      const nextAcceptedAt =
        input.authorizationAccepted || input.termsAccepted
          ? new Date()
          : member.authorizationAcceptedAt
      const statusEffectiveOn = statusChanged ? todayIso() : dateOnly(member.statusSince)
      const nextStatusSince = statusChanged
        ? dateAtStart(statusEffectiveOn)
        : member.statusSince
      const nextEndedOn = statusChanged
        ? TERMINAL_STATUSES.has(nextStatus)
          ? statusEffectiveOn
          : null
        : member.endedOn

      if (input.beneficiary) {
        await this.saveBeneficiary(manager, memberId, input.beneficiary)
      }

      await manager.query(
        `UPDATE core.members
            SET status = $2,
                status_since = $3,
                ended_on = $4,
                is_socio_15_septiembre = $5,
                represented_by_member_id = $6,
                authorization_accepted = $7,
                terms_accepted = $8,
                authorization_accepted_at = $9,
                version = version + 1,
                updated_at = now()
          WHERE id = $1`,
        [
          memberId,
          nextStatus,
          nextStatusSince,
          nextEndedOn,
          nextIsSocio15Septiembre,
          nextRepresentedByMemberId,
          nextAuthorizationAccepted,
          nextTermsAccepted,
          nextAcceptedAt,
        ],
      )
      member.status = nextStatus
      member.statusSince = nextStatusSince
      member.endedOn = nextEndedOn
      member.isSocio15Septiembre = nextIsSocio15Septiembre
      member.representedByMemberId = nextRepresentedByMemberId
      member.authorizationAccepted = nextAuthorizationAccepted
      member.termsAccepted = nextTermsAccepted
      member.authorizationAcceptedAt = nextAcceptedAt
      member.version += 1
      member.updatedAt = new Date()

      let statusEventId: string | null = null
      if (statusChanged) {
        const contributionMisses = await manager.count(ContributionMissEvent, {
          where: { memberId, isCounted: true },
        })

        const statusEvent = await manager.save(
          manager.create(MemberStatusEvent, {
            memberId,
            fromStatus: previousStatus,
            toStatus: nextStatus,
            reason:
              input.reason?.trim().slice(0, 180) ||
              'Cambio de estado desde la edición del socio',
            contributionMissesAtDecision: contributionMisses,
            effectiveOn: statusEffectiveOn,
            decidedBy: context.actorUserId,
            recordedAt: new Date(),
            note: input.note?.trim() || null,
          }),
        )
        statusEventId = statusEvent.id
      }

      const after = await this.auditSnapshot(manager, member)

      return {
        before,
        after,
        statusChange: statusChanged
          ? {
              previousStatus,
              status: nextStatus,
              statusSince: isoDateTime(nextStatusSince),
              endedOn: nextEndedOn,
              effectiveOn: statusEffectiveOn,
              statusEventId,
            }
          : null,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'member.updated',
      entitySchema: 'core',
      entityTable: 'members',
      entityId: memberId,
      before: snapshots.before,
      after: snapshots.after,
      reason: input.reason ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    if (snapshots.statusChange) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'member.status_changed',
        entitySchema: 'core',
        entityTable: 'members',
        entityId: memberId,
        before: {
          status: snapshots.statusChange.previousStatus,
        },
        after: {
          status: snapshots.statusChange.status,
          statusSince: snapshots.statusChange.statusSince,
          endedOn: snapshots.statusChange.endedOn,
          effectiveOn: snapshots.statusChange.effectiveOn,
          statusEventId: snapshots.statusChange.statusEventId,
        },
        reason:
          input.reason?.trim().slice(0, 180) ||
          'Cambio de estado desde la edición del socio',
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })
    }

    return this.getDetail(memberId, associationId)
  }

  async changeStatus(
    memberId: string,
    associationId: string,
    input: ChangeMemberStatusInput,
    context: AuditContext,
  ): Promise<MemberStatusChangeResult> {
    const result = await AppDataSource.transaction(async (manager) => {
      const member = await manager.findOne(Member, {
        where: { id: memberId, associationId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!member) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      if (input.version !== undefined && input.version !== member.version) {
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          'El socio fue modificado por otra operación. Recargue la ficha e intente nuevamente.',
        )
      }

      if (member.status === input.status) {
        throw new AppError(
          409,
          'MEMBER_STATUS_UNCHANGED',
          'El socio ya tiene el estado de membresía indicado.',
        )
      }

      assertStatusTransition(member.status, input.status)

      const effectiveOn = input.effectiveOn ?? todayIso()
      const contributionMisses =
        input.contributionMissesAtDecision ??
        (await manager.count(ContributionMissEvent, {
          where: { memberId, isCounted: true },
        }))

      const previousStatus = member.status
      const previousEndedOn = member.endedOn

      member.status = input.status
      member.statusSince = dateAtStart(effectiveOn)
      member.endedOn = TERMINAL_STATUSES.has(input.status) ? effectiveOn : null

      await manager.save(member)

      const statusEvent = await manager.save(
        manager.create(MemberStatusEvent, {
          memberId,
          fromStatus: previousStatus,
          toStatus: input.status,
          reason: input.reason,
          contributionMissesAtDecision: contributionMisses,
          effectiveOn,
          decidedBy: context.actorUserId,
          recordedAt: new Date(),
          note: input.note ?? null,
        }),
      )

      return {
        previousStatus,
        previousEndedOn,
        statusEvent,
        member,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'member.status_changed',
      entitySchema: 'core',
      entityTable: 'members',
      entityId: memberId,
      before: {
        status: result.previousStatus,
        endedOn: result.previousEndedOn,
      },
      after: {
        status: result.member.status,
        statusSince: isoDateTime(result.member.statusSince),
        endedOn: result.member.endedOn,
        effectiveOn: dateOnly(result.statusEvent.effectiveOn),
        statusEventId: result.statusEvent.id,
      },
      reason: input.reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return {
      memberId,
      memberCode: result.member.memberCode,
      previousStatus: result.previousStatus,
      status: result.member.status,
      statusSince: isoDateTime(result.member.statusSince) ?? '',
      endedOn: result.member.endedOn,
      effectiveOn: dateOnly(result.statusEvent.effectiveOn),
      statusEvent: {
        id: result.statusEvent.id,
        fromStatus: result.statusEvent.fromStatus,
        toStatus: result.statusEvent.toStatus,
        reason: result.statusEvent.reason,
        note: result.statusEvent.note,
        contributionMissesAtDecision: result.statusEvent.contributionMissesAtDecision,
        decidedBy: result.statusEvent.decidedBy,
        recordedAt: isoDateTime(result.statusEvent.recordedAt),
      },
    }
  }

  private async resolveRecommender(
    manager: EntityManager,
    associationId: string,
    recommendedByMemberId: string | undefined,
  ): Promise<string | null> {
    // El patrocinador/referente histórico es opcional: no se exige en el alta
    // ni bloquea el registro del socio. Si se envía, se valida que exista y
    // esté activo; si se omite, se guarda como nulo.
    if (!recommendedByMemberId) {
      return null
    }

    const recommender = await manager.findOne(Member, {
      where: { id: recommendedByMemberId, associationId },
    })

    if (!recommender) {
      throw new AppError(
        422,
        'SPONSOR_NOT_FOUND',
        'El socio patrocinador no existe en esta organización.',
        [
          {
            field: 'recommendedByMemberId',
            message: 'Selecciona un socio activo del padrón como patrocinador.',
          },
        ],
      )
    }

    if (recommender.status !== CoreMemberStatus.ACTIVE) {
      throw new AppError(
        422,
        'SPONSOR_NOT_ACTIVE',
        'El socio patrocinador debe estar en estado activo.',
        [
          {
            field: 'recommendedByMemberId',
            message: `Estado actual del patrocinador: ${recommender.status}.`,
          },
        ],
      )
    }

    return recommender.id
  }

  private async resolveRepresentative(
    manager: EntityManager,
    associationId: string,
    representedByMemberId: string | undefined,
    selfMemberId?: string,
  ): Promise<string> {
    if (!representedByMemberId) {
      throw new AppError(
        422,
        'REPRESENTATIVE_REQUIRED',
        'Selecciona al socio que lo(a) representa.',
        [
          {
            field: 'representedByMemberId',
            message: 'Indica el socio de la asociación que representa al nuevo integrante.',
          },
        ],
      )
    }

    if (selfMemberId && representedByMemberId === selfMemberId) {
      throw new AppError(
        422,
        'REPRESENTATIVE_INVALID',
        'Un socio no puede representarse a sí mismo.',
        [
          {
            field: 'representedByMemberId',
            message: 'Selecciona a otro socio del padrón como representante.',
          },
        ],
      )
    }

    const representative = await manager.findOne(Member, {
      where: { id: representedByMemberId, associationId },
    })

    if (!representative) {
      throw new AppError(
        422,
        'REPRESENTATIVE_NOT_FOUND',
        'El socio representante no existe en esta organización.',
        [
          {
            field: 'representedByMemberId',
            message: 'Selecciona un socio existente del padrón.',
          },
        ],
      )
    }

    return representative.id
  }

  private async saveBeneficiary(
    manager: EntityManager,
    memberId: string,
    input: NonNullable<CreateMemberInput['beneficiary']>,
  ): Promise<void> {
    const identityNumber = input.identityNumber.replace(/\D/g, '')
    const fullName = input.fullName.trim()
    const relationship = input.relationship?.trim() || null
    const phone = input.phone?.trim() || null

    await manager.query(
      `INSERT INTO core.member_beneficiaries
         (member_id, full_name, identity_ciphertext, identity_last4, relationship, phone)
       VALUES ($1::uuid, $2, $3, $4, $5, $6)
       ON CONFLICT (member_id) DO UPDATE
         SET full_name = EXCLUDED.full_name,
             identity_ciphertext = EXCLUDED.identity_ciphertext,
             identity_last4 = EXCLUDED.identity_last4,
             relationship = EXCLUDED.relationship,
             phone = EXCLUDED.phone,
             updated_at = now()`,
      [
        memberId,
        fullName,
        encryptPii(identityNumber),
        identityNumber.slice(-4),
        relationship,
        phone,
      ],
    )
  }

  /**
   * Registra el pago único de Aportación Inicial dentro de la misma transacción
   * del alta. El monto total se toma de la Configuración institucional y el
   * Seguro de Desgravamen se descuenta según la regla vigente; se emite un
   * comprobante secuencial COM.
   */
  private async recordInitialContribution(
    manager: EntityManager,
    associationId: string,
    memberId: string,
    paymentDate: string,
    input: CreateMemberInput,
    context: AuditContext,
  ) {
    const configuration = await configurationService.getOrCreate(manager, associationId)
    const breakdown = initialContributionConfig(
      Number(configuration.montoAportacionInicial).toFixed(2),
    )
    if (Number(breakdown.totalAmount) <= 0) {
      return null
    }
    const method = input.initialContributionMethod ?? 'cash'
    const externalReference = input.initialContributionReference?.trim() || null
    const fund = await getFundForUpdate(manager, associationId, 'savings')
    const receiptNumber = await nextReceiptNumber(manager, associationId)

    const receipt = await manager.save(
      manager.create(PaymentReceipt, {
        associationId,
        fundId: fund.id,
        memberId,
        receiptNumber,
        paymentKind: 'initial_contribution',
        grossAmount: breakdown.totalAmount,
        paymentMethod: method,
        medioPago: medioPagoFor(method),
        capitalAmount: breakdown.netAmount,
        interestAmount: '0.00',
        penaltyAmount: '0.00',
        adminFeeAmount: breakdown.insuranceAmount,
        externalReference,
        receivedOn: paymentDate,
        status: FinancePaymentStatus.CONFIRMED,
        receivedBy: context.actorUserId,
        confirmedBy: context.actorUserId,
        confirmedAt: new Date(),
        reversalOfId: null,
        journalEntryId: null,
        idempotencyKeyHmac: null,
      }),
    )

    const rows = await manager.query<Array<{ id: string }>>(
      `INSERT INTO finance.member_initial_contributions
         (association_id,
          member_id,
          receipt_id,
          receipt_number,
          payment_date,
          total_amount,
          insurance_amount,
          net_amount,
          payment_method,
          external_reference,
          created_by)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5::date, $6::numeric, $7::numeric, $8::numeric, $9, $10, $11::uuid)
       RETURNING id`,
      [
        associationId,
        memberId,
        receipt.id,
        receiptNumber,
        paymentDate,
        breakdown.totalAmount,
        breakdown.insuranceAmount,
        breakdown.netAmount,
        method,
        externalReference,
        context.actorUserId,
      ],
    )

    return {
      id: rows[0]?.id ?? receipt.id,
      receiptNumber,
      paymentDate: dateOnly(paymentDate),
      totalAmount: breakdown.totalAmount,
      insuranceAmount: breakdown.insuranceAmount,
      netAmount: breakdown.netAmount,
      method,
      externalReference,
    }
  }

  /**
   * Crea, dentro de la misma transacción del alta, las tres cuentas base del
   * socio. Es idempotente por el índice único parcial (member_id, account_type).
   */
  /**
   * Genera la obligacion de Ahorro Mensual del periodo actual para el socio
   * recien creado. No marca pagado el Aporte Inicial: son conceptos distintos.
   */
  private async ensureCurrentContributionDue(
    manager: EntityManager,
    associationId: string,
    memberId: string,
  ): Promise<{ id: string; period: string; expectedAmount: string } | null> {
    const period = currentPeriod()
    const [year = 0, month = 1] = period.split('-').map(Number)
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
    const periodEnd = `${period}-${String(lastDay).padStart(2, '0')}`

    const planRows = await manager.query<
      Array<{ id: string; amount: string; due_day: number }>
    >(
      `SELECT id, amount::text AS amount, due_day
         FROM savings.contribution_plans
        WHERE association_id = $1
          AND status = 'active'
          AND effective_from <= $2::date
          AND (effective_to IS NULL OR effective_to >= $2::date)
        ORDER BY effective_from DESC
        LIMIT 1`,
      [associationId, periodEnd],
    )
    const plan = planRows[0]
    if (!plan) return null

    const accountRows = await manager.query<Array<{ id: string }>>(
      `SELECT id
         FROM savings.member_savings_accounts
        WHERE member_id = $1
          AND account_type = 'contribution_certificate'
          AND status = 'active'
        ORDER BY opened_on DESC
        LIMIT 1`,
      [memberId],
    )
    const account = accountRows[0]
    if (!account) return null

    const existing = await manager.findOne(ContributionDue, {
      where: { memberId, periodKey: period },
    })
    if (existing) {
      return {
        id: existing.id,
        period,
        expectedAmount: toMoney(existing.expectedAmount),
      }
    }

    const configuration = await configurationService.getOrCreate(manager, associationId)
    const expectedAmount = toMoney(
      configuration.montoAportacionMensual ?? plan.amount,
    )
    const dueDay = Math.min(Math.max(Number(plan.due_day), 1), lastDay)
    const due = await manager.save(
      manager.create(ContributionDue, {
        memberId,
        savingsAccountId: account.id,
        planId: plan.id,
        periodKey: period,
        dueOn: `${period}-${String(dueDay).padStart(2, '0')}`,
        expectedAmount,
        paidAmount: '0.00',
        status: SavingsDueStatus.PENDING,
      }),
    )

    return { id: due.id, period, expectedAmount }
  }

  private async initializeBaseAccounts(
    manager: EntityManager,
    associationId: string,
    memberId: string,
    openedOn: string,
  ): Promise<string[]> {
    const plans = await manager.query<Array<{ id: string }>>(
      `SELECT id
         FROM savings.contribution_plans
        WHERE association_id = $1
          AND status = 'active'
        ORDER BY effective_from DESC
        LIMIT 1`,
      [associationId],
    )
    const planId = plans[0]?.id ?? null

    // La tabla conserva el índice único histórico (member_id, plan_id, opened_on).
    // Certificados y Ahorro Ordinario comparten el plan vigente, por lo que el
    // Ahorro Ordinario se apertura con fecha del día anterior (mismo criterio
    // usado por la estructura actual de cuentas de ASOCIA).
    const ordinaryOpenedOn = (() => {
      const date = new Date(`${openedOn}T00:00:00.000Z`)
      if (Number.isNaN(date.getTime())) return openedOn
      date.setUTCDate(date.getUTCDate() - 1)
      return date.toISOString().slice(0, 10)
    })()

    const accounts: Array<{ type: string; planId: string | null; openedOn: string }> = [
      { type: 'contribution_certificate', planId, openedOn },
      { type: 'ordinary_savings', planId, openedOn: ordinaryOpenedOn },
      { type: 'voluntary_credit_fund', planId: null, openedOn },
    ]

    for (const account of accounts) {
      await manager.query(
        `INSERT INTO savings.member_savings_accounts
           (member_id, plan_id, account_type, opened_on, closed_on, status)
         SELECT $1::uuid, $2::uuid, $3::varchar, $4::date, NULL, 'active'
          WHERE NOT EXISTS (
            SELECT 1
              FROM savings.member_savings_accounts existing
             WHERE existing.member_id = $1::uuid
               AND existing.account_type = $3::varchar
               AND existing.status = 'active'
               AND existing.closed_on IS NULL
          )`,
        [memberId, account.planId, account.type, account.openedOn],
      )
    }

    return accounts.map((account) => account.type)
  }

  private async createPortalAccess(
    manager: EntityManager,
    associationId: string,
    member: Member,
    person: Person,
    input: Pick<CreateMemberInput, 'email' | 'identityNumber'>,
  ): Promise<MemberInitialCredentials> {
    const emailContact = await manager.findOne(PersonContact, {
      where: { personId: person.id, kind: 'email' },
      order: { isPrimary: 'DESC', createdAt: 'ASC' },
    })

    const email = input.email
      ? normalizeEmail(input.email)
      : emailContact
        ? safeDecrypt(emailContact.valueCiphertext)
        : null

    const identity = input.identityNumber
      ? normalizeIdentity(input.identityNumber)
      : null

    const preferredUsername = identity || email || member.memberCode
    const temporaryPassword = generateTemporaryPassword()
    const passwordHash = await bcrypt.hash(temporaryPassword, env.BCRYPT_ROUNDS)
    const now = new Date()

    let user = await manager.findOne(User, { where: { personId: person.id } })

    if (user) {
      user.status = AuthUserStatus.ACTIVE
      user.passwordLoginEnabled = true
      user.emailNormalized = email ?? user.emailNormalized
      user.failedAttempts = 0
      user.lockedUntil = null
      user.credentialsChangedAt = now
      user.tokensValidAfter = now
      user = await manager.save(user)
    } else {
      user = await manager.save(
        manager.create(User, {
          personId: person.id,
          username: await this.uniquePortalUsername(manager, preferredUsername),
          emailNormalized: email,
          status: AuthUserStatus.ACTIVE,
          passwordLoginEnabled: true,
          failedAttempts: 0,
          lockedUntil: null,
          credentialsChangedAt: now,
          tokensValidAfter: now,
          lastLoginAt: null,
        }),
      )
    }

    let credential = await manager.findOne(PasswordCredential, {
      where: { userId: user.id },
    })

    if (credential) {
      credential.passwordHash = passwordHash
      credential.changedAt = now
      credential.mustReset = true
      await manager.save(credential)
    } else {
      await manager.save(
        manager.create(PasswordCredential, {
          userId: user.id,
          passwordHash,
          changedAt: now,
          mustReset: true,
        }),
      )
    }

    const memberRole = await manager.findOne(Role, { where: { code: 'member' } })

    if (!memberRole) {
      throw new AppError(
        500,
        'MEMBER_ROLE_NOT_CONFIGURED',
        'No existe el rol "member" para habilitar el Portal de Socios.',
      )
    }

    const assignments = await manager.count(UserRoleAssignment, {
      where: { userId: user.id },
    })

    if (assignments === 0) {
      await manager.save(
        manager.create(UserRoleAssignment, {
          userId: user.id,
          associationId,
          roleId: memberRole.id,
          grantedBy: null,
          grantedAt: now,
          revokedAt: null,
          expiresAt: null,
        }),
      )
    }

    return {
      username: user.username,
      temporaryPassword,
      mustChangePassword: true,
      loginKind: identity ? 'identity' : email ? 'email' : 'memberCode',
    }
  }

  private async uniquePortalUsername(
    manager: EntityManager,
    preferred: string,
  ): Promise<string> {
    const base = safeUsername(preferred)
    let candidate = base
    let attempt = 0

    while (await manager.findOne(User, { where: { username: candidate } })) {
      attempt += 1
      candidate = safeUsername(`${base}-${attempt}`)
    }

    return candidate
  }

  private async resolvePersonForCreate(
    manager: EntityManager,
    associationId: string,
    input: CreateMemberInput,
  ): Promise<Person> {
    if (input.personId) {
      const person = await manager.findOne(Person, { where: { id: input.personId } })

      if (!person) {
        throw new AppError(404, 'PERSON_NOT_FOUND', 'La persona indicada no existe.')
      }

      await this.assertPersonCanJoin(manager, person.id, associationId)
      return this.applyPersonData(manager, person, input)
    }

    if (input.identityNumber) {
      const type = normalizeIdentityType(input.identityType ?? 'CEDULA') ?? 'CEDULA'
      const identityHmac = hmacHex(normalizeDocumentNumber(type, input.identityNumber))
      const existingPerson = await manager.findOne(Person, {
        where: { identityLookupHmac: identityHmac },
      })

      if (existingPerson) {
        throw new AppError(
          409,
          'IDENTITY_ALREADY_REGISTERED',
          'El número de documento ya está registrado en el sistema.',
          [
            {
              field: 'identityNumber',
              message: 'Ya existe una persona registrada con ese número de documento.',
            },
          ],
        )
      }
    }

    if (input.email) {
      const contact = await manager.findOne(PersonContact, {
        where: {
          kind: 'email',
          lookupHmac: hmacHex(normalizeEmail(input.email)),
        },
      })

      if (contact) {
        throw new AppError(
          409,
          'EMAIL_ALREADY_REGISTERED',
          'El correo electrónico ya está registrado en el sistema.',
          [
            {
              field: 'email',
              message: 'Ya existe una persona registrada con ese correo electrónico.',
            },
          ],
        )
      }
    }

    const names = this.namesFrom(input, true)
    const created = manager.create(Person, {
      givenNames: names.givenNames,
      familyNames: names.familyNames,
      birthDate: input.birthDate ?? null,
      identityType: null,
      identityCiphertext: null,
      identityLookupHmac: null,
      identityLast4: null,
    })

    await manager.save(created)

    return this.applyPersonData(manager, created, input)
  }

  private async assertPersonCanJoin(
    manager: EntityManager,
    personId: string,
    associationId: string,
  ): Promise<void> {
    const memberships = await manager.find(Member, { where: { personId } })
    const sameAssociation = memberships.find(
      (membership) => membership.associationId === associationId,
    )

    if (sameAssociation) {
      throw new AppError(
        409,
        'PERSON_ALREADY_MEMBER',
        'La persona ya está registrada como socio en esta organización.',
      )
    }

    if (memberships.length > 0) {
      throw new AppError(
        409,
        'PERSON_BELONGS_TO_OTHER_ASSOCIATION',
        'La persona pertenece a otra organización y no puede vincularse desde aquí.',
      )
    }
  }

  private async applyPersonData(
    manager: EntityManager,
    person: Person,
    input: CreateMemberInput | UpdateMemberInput,
  ): Promise<Person> {
    if (input.name !== undefined) {
      const names = splitFullName(input.name)
      person.givenNames = names.givenNames
      person.familyNames = names.familyNames
    } else {
      if (input.givenNames !== undefined) person.givenNames = input.givenNames
      if (input.familyNames !== undefined) person.familyNames = input.familyNames
    }

    if (input.birthDate !== undefined) person.birthDate = input.birthDate

    if (input.birthPlace !== undefined) {
      person.birthPlace = optionalTextOrNull(input.birthPlace)
    }
    if (input.nationality !== undefined) {
      person.nationality = optionalTextOrNull(input.nationality)
    }
    if (input.occupation !== undefined) {
      person.occupation = optionalTextOrNull(input.occupation)
    }
    if (input.address !== undefined) {
      person.addressLine = optionalTextOrNull(input.address)
    }
    if (input.city !== undefined) {
      person.city = optionalTextOrNull(input.city)
    }
    if (input.province !== undefined) {
      person.province = optionalTextOrNull(input.province)
    }

    const requestedType =
      input.identityType !== undefined ? normalizeIdentityType(input.identityType) : undefined
    const effectiveType =
      requestedType ?? normalizeIdentityType(person.identityType) ?? null

    if (input.identityNumber !== undefined) {
      if (!effectiveType) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          'Selecciona un tipo de documento válido antes de registrar el número.',
          [
            {
              field: 'identityType',
              message: 'El tipo de documento debe ser CEDULA, PASAPORTE o RUC.',
            },
          ],
        )
      }

      const invalidMessage = documentNumberError(effectiveType, input.identityNumber)
      if (invalidMessage) {
        throw new AppError(422, 'VALIDATION_ERROR', invalidMessage, [
          { field: 'identityNumber', message: invalidMessage },
        ])
      }

      const normalized = normalizeDocumentNumber(effectiveType, input.identityNumber)
      const identityHmac = hmacHex(normalized)

      const existing = await manager.findOne(Person, {
        where: { identityLookupHmac: identityHmac },
      })

      if (existing && existing.id !== person.id) {
        throw new AppError(
          409,
          'IDENTITY_ALREADY_REGISTERED',
          'El número de documento ya está registrado en otra ficha.',
          [
            {
              field: 'identityNumber',
              message: 'Ya existe un socio o persona con ese número de documento.',
            },
          ],
        )
      }

      person.identityType = effectiveType
      person.identityCiphertext = encryptPii(normalized)
      person.identityLookupHmac = identityHmac
      person.identityLast4 = normalized.slice(-4)
    } else if (requestedType) {
      if (!requestedType) {
        throw new AppError(422, 'VALIDATION_ERROR', 'El tipo de documento no es válido.', [
          {
            field: 'identityType',
            message: 'El tipo de documento debe ser CEDULA, PASAPORTE o RUC.',
          },
        ])
      }

      const currentIdentity = safeDecrypt(person.identityCiphertext)
      if (currentIdentity) {
        const invalidMessage = documentNumberError(requestedType, currentIdentity)
        if (invalidMessage) {
          throw new AppError(422, 'VALIDATION_ERROR', invalidMessage, [
            { field: 'identityNumber', message: invalidMessage },
          ])
        }
      }

      person.identityType = requestedType
    }

    return manager.save(person)
  }

  private namesFrom(
    input: CreateMemberInput | UpdateMemberInput,
    required: boolean,
  ): PersonNames {
    if (input.name !== undefined) return splitFullName(input.name)

    const givenNames = input.givenNames ?? (required ? 'Socio' : '')
    const familyNames = input.familyNames ?? ''

    return { givenNames, familyNames }
  }

  private contactSpecsFrom(input: CreateMemberInput | UpdateMemberInput): ContactSpec[] {
    const specs: ContactSpec[] = []

    if (input.email) {
      specs.push({
        kind: 'email',
        value: storedContactValue('email', input.email),
        isPrimary: true,
        replacePrimary: true,
      })
    }

    if (input.phone) {
      specs.push({
        kind: 'phone',
        value: storedContactValue('phone', input.phone),
        isPrimary: true,
        replacePrimary: true,
      })
    }

    if (input.address) {
      specs.push({
        kind: 'address',
        value: storedContactValue('address', input.address),
        isPrimary: true,
        replacePrimary: true,
      })
    }

    for (const contact of input.contacts ?? []) {
      specs.push({
        kind: contact.kind,
        value: storedContactValue(contact.kind, contact.value),
        isPrimary: contact.isPrimary ?? false,
        replacePrimary: false,
      })
    }

    const deduped = new Map<string, ContactSpec>()

    for (const spec of specs) {
      const key = `${spec.kind}:${normalizeContactValue(spec.kind, spec.value)}`
      const existing = deduped.get(key)

      if (existing) {
        existing.isPrimary = existing.isPrimary || spec.isPrimary
        existing.replacePrimary = existing.replacePrimary || spec.replacePrimary
      } else {
        deduped.set(key, { ...spec })
      }
    }

    return [...deduped.values()]
  }

  private async upsertContacts(
    manager: EntityManager,
    associationId: string,
    personId: string,
    specs: ContactSpec[],
    options: { replacePrimary: boolean },
  ): Promise<void> {
    if (specs.length === 0) return

    const existing = await manager.find(PersonContact, {
      where: { personId },
      order: { isPrimary: 'DESC', createdAt: 'ASC' },
    })

    for (const spec of specs) {
      const normalized = normalizeContactValue(spec.kind, spec.value)

      if (spec.kind === 'email') {
        await this.assertEmailAvailable(manager, associationId, normalized, personId)
      }

      const replacePrimary = options.replacePrimary && spec.replacePrimary
      const hasPrimary = existing.some(
        (contact) => contact.kind === spec.kind && contact.isPrimary,
      )

      let contact = replacePrimary
        ? existing.find((item) => item.kind === spec.kind && item.isPrimary) ??
          existing.find((item) => item.kind === spec.kind)
        : undefined

      if (!contact) {
        contact = existing.find(
          (item) => item.kind === spec.kind && item.lookupHmac === hmacHex(normalized),
        )
      }

      const shouldBePrimary = spec.isPrimary || (replacePrimary && !hasPrimary)

      if (contact) {
        const currentValue = safeDecrypt(contact.valueCiphertext)

        if (currentValue !== spec.value) {
          contact.valueCiphertext = encryptPii(spec.value)
          contact.lookupHmac = hmacHex(normalized)
          contact.verifiedAt = null
        }

        if (shouldBePrimary && !contact.isPrimary) {
          for (const item of existing) {
            if (item.kind === spec.kind && item.isPrimary) {
              item.isPrimary = false
              await manager.save(item)
            }
          }

          contact.isPrimary = true
        }

        await manager.save(contact)
        continue
      }

      if (shouldBePrimary) {
        for (const item of existing) {
          if (item.kind === spec.kind && item.isPrimary) {
            item.isPrimary = false
            await manager.save(item)
          }
        }
      }

      const created = manager.create(PersonContact, {
        personId,
        kind: spec.kind,
        valueCiphertext: encryptPii(spec.value),
        lookupHmac: hmacHex(normalized),
        verifiedAt: null,
        isPrimary: shouldBePrimary,
      })

      await manager.save(created)
      existing.push(created)
    }
  }

  private async assertEmailAvailable(
    manager: EntityManager,
    associationId: string,
    email: string,
    personId: string,
  ): Promise<void> {
    // Unicidad global del correo en la base de datos: ninguna otra persona
    // (con o sin membresía) puede tener el mismo correo normalizado.
    const owner = await manager
      .createQueryBuilder(PersonContact, 'contact')
      .where('contact.kind = :kind', { kind: 'email' })
      .andWhere('contact.lookup_hmac = :hmac', { hmac: hmacHex(normalizeEmail(email)) })
      .andWhere('contact.person_id != :personId', { personId })
      .getCount()

    if (owner > 0) {
      throw new AppError(
        409,
        'EMAIL_ALREADY_REGISTERED',
        'El correo electrónico ya está asociado a otra persona registrada.',
        [
          {
            field: 'email',
            message: 'Ya existe una persona registrada con ese correo electrónico.',
          },
        ],
      )
    }
  }

  private async nextMemberCode(
    manager: EntityManager,
    associationId: string,
  ): Promise<string> {
    const rows = await manager.query<Array<{ member_code: string }>>(
      'SELECT member_code FROM core.members WHERE association_id = $1',
      [associationId],
    )

    const used = new Set(rows.map((row) => row.member_code))
    let max = 0

    for (const code of used) {
      const match = /^AS-(\d+)$/.exec(code)

      if (match?.[1]) max = Math.max(max, Number(match[1]))
    }

    let sequence = max + 1

    while (used.has(`AS-${String(sequence).padStart(3, '0')}`)) sequence += 1

    return `AS-${String(sequence).padStart(3, '0')}`
  }

  private async auditSnapshot(
    manager: EntityManager,
    member: Member,
  ): Promise<Record<string, unknown>> {
    const contacts = await manager.find(PersonContact, {
      where: { personId: member.personId },
    })

    return {
      memberCode: member.memberCode,
      status: member.status,
      joinedOn: dateOnly(member.joinedOn),
      name: fullName(member.person),
      birthDate: member.person.birthDate ? dateOnly(member.person.birthDate) : null,
      birthPlace: member.person.birthPlace ?? null,
      nationality: member.person.nationality ?? null,
      occupation: member.person.occupation ?? null,
      addressLine: member.person.addressLine ?? null,
      city: member.person.city ?? null,
      province: member.person.province ?? null,
      identityType: member.person.identityType,
      identityLast4: member.person.identityLast4,
      isSocio15Septiembre: member.isSocio15Septiembre,
      representedByMemberId: member.representedByMemberId,
      authorizationAccepted: member.authorizationAccepted,
      termsAccepted: member.termsAccepted,
      contacts: contacts
        .map((contact) => ({
          kind: contact.kind,
          isPrimary: contact.isPrimary,
          verified: contact.verifiedAt !== null,
        }))
        .sort((left, right) => left.kind.localeCompare(right.kind)),
    }
  }

  private async contactsByPerson(
    personIds: string[],
  ): Promise<Map<string, PersonContact[]>> {
    const map = new Map<string, PersonContact[]>()

    if (personIds.length === 0) return map

    const contacts = await AppDataSource.getRepository(PersonContact).find({
      where: { personId: In([...new Set(personIds)]) },
      order: { isPrimary: 'DESC', createdAt: 'ASC' },
    })

    for (const contact of contacts) {
      const current = map.get(contact.personId) ?? []
      current.push(contact)
      map.set(contact.personId, current)
    }

    return map
  }

  private primaryContact(
    contacts: PersonContact[],
    kind: string,
  ): PersonContact | undefined {
    return (
      contacts.find((contact) => contact.kind === kind && contact.isPrimary) ??
      contacts.find((contact) => contact.kind === kind)
    )
  }

  private async financialSummary(memberId: string): Promise<MemberDetailDto['financial']> {
    const [
      accountRows,
      fundBalances,
      dueRows,
      loanRows,
      overdueInstallmentRows,
      coverageRows,
    ] = await Promise.all([
      AppDataSource.query<SavingsAccountRow[]>(
        `SELECT COUNT(*)::int AS accounts,
                COUNT(*) FILTER (WHERE status = 'active')::int AS active_accounts
         FROM savings.member_savings_accounts
         WHERE member_id = $1`,
        [memberId],
      ),
      memberFundBalances(AppDataSource.manager, memberId),
      AppDataSource.query<DueSummaryRow[]>(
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
        [memberId],
      ),
      AppDataSource.query<LoanSummaryRow[]>(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = 'active')::int AS active,
                COUNT(*) FILTER (WHERE status = 'overdue')::int AS overdue,
                COUNT(*) FILTER (WHERE status IN ('pending_disbursement', 'active', 'overdue'))::int AS active_or_approved,
                COALESCE(SUM(principal_outstanding) FILTER (
                  WHERE status IN ('pending_disbursement', 'active', 'overdue')
                ), 0)::text AS principal_outstanding,
                COALESCE(SUM(interest_outstanding) FILTER (
                  WHERE status IN ('pending_disbursement', 'active', 'overdue')
                ), 0)::text AS interest_outstanding
         FROM credit.loans
         WHERE member_id = $1`,
        [memberId],
      ),
      AppDataSource.query<CountRow[]>(
        `SELECT COUNT(*)::int AS count
         FROM credit.loan_installments installment
         INNER JOIN credit.loans loan ON loan.id = installment.loan_id
         WHERE loan.member_id = $1 AND installment.status = $2`,
        [memberId, CreditInstallmentStatus.OVERDUE],
      ),
      AppDataSource.query<CoverageSummaryRow[]>(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status = $2)::int AS active
         FROM insurance.member_coverages
         WHERE member_id = $1`,
        [memberId, InsuranceCoverageStatus.ACTIVE],
      ),
    ])

    const accounts = accountRows[0] ?? { accounts: 0, active_accounts: 0 }
    const dues = dueRows[0] ?? {
      expected: '0',
      paid: '0',
      pending_amount: '0',
      pending_dues: 0,
      overdue_dues: 0,
    }
    const loans = loanRows[0] ?? {
      total: 0,
      active: 0,
      overdue: 0,
      active_or_approved: 0,
      principal_outstanding: '0',
      interest_outstanding: '0',
    }
    const overdueInstallments = overdueInstallmentRows[0] ?? { count: 0 }
    const coverages = coverageRows[0] ?? { total: 0, active: 0 }

    return {
      savings: {
        accounts: toInt(accounts.accounts),
        activeAccounts: toInt(accounts.active_accounts),
        balance: toMoney(fundBalances.total),
        balances: {
          contributionCertificate: toMoney(fundBalances.certificates),
          ordinarySavings: toMoney(fundBalances.ordinary),
          voluntaryCreditFund: toMoney(fundBalances.voluntary),
          total: toMoney(fundBalances.total),
          blocked: toMoney(fundBalances.blocked),
          available: toMoney(fundBalances.available.total),
        },
        expectedDues: toMoney(dues.expected),
        paidDues: toMoney(dues.paid),
        pendingAmount: toMoney(dues.pending_amount),
        pendingDues: toInt(dues.pending_dues),
        overdueDues: toInt(dues.overdue_dues),
      },
      loans: {
        total: toInt(loans.total),
        active: toInt(loans.active),
        overdue: toInt(loans.overdue),
        activeOrApproved: toInt(loans.active_or_approved),
        principalOutstanding: toMoney(loans.principal_outstanding),
        interestOutstanding: toMoney(loans.interest_outstanding),
        totalOutstanding: toMoney(
          Number(loans.principal_outstanding) + Number(loans.interest_outstanding),
        ),
        overdueInstallments: toInt(overdueInstallments.count),
      },
      insurance: {
        totalCoverages: toInt(coverages.total),
        activeCoverages: toInt(coverages.active),
      },
    }
  }

  async uploadDocument(
    memberId: string,
    associationId: string,
    input: UploadMemberDocumentInput,
    context: AuditContext,
  ): Promise<MemberDocumentDto> {
    const encoded = input.contentBase64.replace(/^data:[^;]+;base64,/, '')
    const buffer = Buffer.from(encoded, 'base64')
    if (buffer.length === 0 || buffer.length > MAX_DOCUMENT_BYTES) {
      throw new AppError(
        422,
        'DOCUMENT_SIZE_INVALID',
        `El archivo debe tener entre 1 byte y ${(MAX_DOCUMENT_BYTES / 1024).toFixed(0)} KB.`,
      )
    }

    return this.persistMemberDocument(
      memberId,
      associationId,
      {
        documentType: input.documentType,
        fileName: input.fileName.trim(),
        contentType: input.contentType,
        buffer,
      },
      context,
      {
        maxBytes: MAX_DOCUMENT_BYTES,
        replaceExisting: false,
        eventType: 'member.document_uploaded',
        reason: 'Carga de documento del expediente del socio',
      },
    )
  }

  /**
   * Carga la planilla de luz del socio (PDF o imagen, hasta 5 MB) y la guarda
   * como documento del expediente. Si ya existía una planilla activa, se
   * reemplaza (soft-delete del archivo anterior).
   */
  async uploadPlanillaLuz(
    memberId: string,
    associationId: string,
    input: UploadPlanillaLuzInput,
    context: AuditContext,
  ): Promise<MemberDocumentDto> {
    const contentType = (input.contentType ?? '').trim().toLowerCase()
    const originalName = path.basename((input.originalName ?? '').trim() || 'planilla-luz')
    const allowedExtensions = PLANILLA_LUZ_MIME_TYPES[contentType]

    if (!allowedExtensions) {
      throw new AppError(
        422,
        'INVALID_DOCUMENT_TYPE',
        'La planilla de luz debe ser un archivo PDF o una imagen (JPG, PNG o WEBP).',
        [
          {
            field: 'file',
            message: 'Formatos permitidos: PDF, JPG, JPEG, PNG o WEBP.',
          },
        ],
      )
    }

    const lowerName = originalName.toLowerCase()
    if (!allowedExtensions.some((extension) => lowerName.endsWith(extension))) {
      throw new AppError(
        422,
        'INVALID_DOCUMENT_TYPE',
        'La extensión del archivo no coincide con un PDF o imagen válida.',
        [
          {
            field: 'file',
            message: `Para ${contentType} usa extensión ${allowedExtensions.join(' o ')}.`,
          },
        ],
      )
    }

    if (!input.buffer || input.buffer.length === 0) {
      throw new AppError(422, 'DOCUMENT_EMPTY', 'El archivo de la planilla de luz está vacío.')
    }

    if (input.buffer.length > MAX_PLANILLA_LUZ_BYTES || input.size > MAX_PLANILLA_LUZ_BYTES) {
      throw new AppError(
        413,
        'FILE_TOO_LARGE',
        'La planilla de luz no puede superar los 5 MB.',
      )
    }

    if (!isValidPlanillaLuzSignature(contentType, input.buffer)) {
      throw new AppError(
        422,
        'INVALID_DOCUMENT_CONTENT',
        'El archivo no tiene una estructura válida de PDF o imagen.',
      )
    }

    const sanitizedName =
      originalName
        .replace(/[^a-zA-Z0-9._()\- ]+/g, '_')
        .replace(/\s+/g, ' ')
        .slice(-240)
        .trim() || 'planilla-luz'

    return this.persistMemberDocument(
      memberId,
      associationId,
      {
        documentType: 'planilla_luz',
        fileName: sanitizedName,
        contentType,
        buffer: input.buffer,
      },
      context,
      {
        maxBytes: MAX_PLANILLA_LUZ_BYTES,
        replaceExisting: true,
        eventType: 'member.planilla_luz_uploaded',
        reason: 'Carga de la planilla de luz del socio',
      },
    )
  }

  private async persistMemberDocument(
    memberId: string,
    associationId: string,
    input: {
      documentType: string
      fileName: string
      contentType: string
      buffer: Buffer
    },
    context: AuditContext,
    options: {
      maxBytes: number
      replaceExisting: boolean
      eventType: string
      reason: string
    },
  ): Promise<MemberDocumentDto> {
    const memberRows = await AppDataSource.query<Array<{ id: string }>>(
      `SELECT id FROM core.members WHERE id = $1 AND association_id = $2`,
      [memberId, associationId],
    )
    if (!memberRows[0]) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    const buffer = input.buffer
    if (buffer.length === 0 || buffer.length > options.maxBytes) {
      throw new AppError(
        422,
        'DOCUMENT_SIZE_INVALID',
        `El archivo debe tener entre 1 byte y ${(options.maxBytes / 1024).toFixed(0)} KB.`,
      )
    }

    const safeName =
      path
        .basename(input.fileName)
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .slice(-160) || 'documento'
    const objectKey = `${associationId}/${memberId}/${randomBytes(16).toString('hex')}-${safeName}`
    const absolutePath = path.join(DOCUMENT_STORAGE_ROOT, objectKey)
    await fs.mkdir(path.dirname(absolutePath), { recursive: true })
    await fs.writeFile(absolutePath, buffer)

    const sha256 = createHash('sha256').update(buffer).digest('hex')
    const retention = new Date()
    retention.setUTCFullYear(retention.getUTCFullYear() + 7)
    const retentionUntil = retention.toISOString().slice(0, 10)

    let created: MemberDocumentDto
    try {
      created = await AppDataSource.transaction(async (manager) => {
        if (options.replaceExisting) {
          await manager.query(
            `UPDATE documents.files file
                SET deleted_at = now()
               FROM core.member_documents document
              WHERE document.file_id = file.id
                AND document.member_id = $1
                AND document.document_type = $2
                AND file.deleted_at IS NULL`,
            [memberId, input.documentType],
          )
        }

        const files = await manager.query<Array<{ id: string }>>(
          `INSERT INTO documents.files
             (association_id, owner_member_id, uploaded_by, object_key,
              original_filename, content_type, byte_size, sha256,
              classification, malware_scan_status, retention_until)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'confidential', 'clean', $9)
           RETURNING id`,
          [
            associationId,
            memberId,
            context.actorUserId,
            objectKey,
            input.fileName,
            input.contentType,
            String(buffer.length),
            sha256,
            retentionUntil,
          ],
        )
        const fileId = files[0]!.id

        const documents = await manager.query<Array<{ id: string; created_at: string }>>(
          `INSERT INTO core.member_documents (member_id, file_id, document_type)
           VALUES ($1, $2, $3)
           RETURNING id, created_at`,
          [memberId, fileId, input.documentType],
        )
        const document = documents[0]!

        return {
          id: document.id,
          documentType: input.documentType,
          fileId,
          fileName: input.fileName,
          contentType: input.contentType,
          byteSize: String(buffer.length),
          classification: 'confidential',
          createdAt: isoDateTime(document.created_at),
        } satisfies MemberDocumentDto
      })
    } catch (error) {
      await fs.unlink(absolutePath).catch(() => undefined)
      throw error
    }

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: options.eventType,
      entitySchema: 'core',
      entityTable: 'member_documents',
      entityId: created.id,
      after: {
        memberId,
        fileId: created.fileId,
        documentType: created.documentType,
        fileName: created.fileName,
        contentType: created.contentType,
        byteSize: created.byteSize,
      },
      reason: options.reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return created
  }

  async downloadDocument(
    memberId: string,
    documentId: string,
    associationId: string,
  ): Promise<{ buffer: Buffer; fileName: string; contentType: string }> {
    const rows = await AppDataSource.query<DocumentFileRow[]>(
      `SELECT document.id,
              document.document_type,
              document.file_id,
              file.original_filename,
              file.content_type,
              file.byte_size::text AS byte_size,
              file.classification,
              file.object_key,
              document.created_at
         FROM core.member_documents document
         INNER JOIN documents.files file ON file.id = document.file_id
         INNER JOIN core.members member ON member.id = document.member_id
        WHERE document.id = $1
          AND document.member_id = $2
          AND member.association_id = $3
          AND file.deleted_at IS NULL`,
      [documentId, memberId, associationId],
    )
    const row = rows[0]
    if (!row) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'El documento no existe en esta organización.')
    }

    const absolutePath = path.resolve(DOCUMENT_STORAGE_ROOT, row.object_key)
    const root = path.resolve(DOCUMENT_STORAGE_ROOT)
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
        'DOCUMENT_FILE_NOT_FOUND',
        'El archivo físico del documento no está disponible. Vuelve a subirlo.',
      )
    }
  }

  /**
   * Guarda el PDF de la cédula en `/uploads/socios/cedulas/` y persiste su
   * ruta relativa, nombre, tamaño y fecha en `core.members`. Solo admite
   * `application/pdf`, extensión `.pdf`, firma `%PDF-` y hasta 5 MB.
   */
  async uploadCedulaPdf(
    memberId: string,
    associationId: string,
    input: UploadCedulaPdfInput,
    context: AuditContext,
  ): Promise<MemberCedulaPdfDto> {
    const memberRows = await AppDataSource.query<
      Array<{ id: string; member_code: string; cedula_pdf_path: string | null }>
    >(
      `SELECT id, member_code, cedula_pdf_path
         FROM core.members
        WHERE id = $1 AND association_id = $2`,
      [memberId, associationId],
    )
    const member = memberRows[0]

    if (!member) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    const contentType = (input.contentType ?? '').trim().toLowerCase()
    const originalName = path.basename((input.originalName ?? '').trim() || 'cedula-identidad.pdf')

    if (contentType !== 'application/pdf' || !originalName.toLowerCase().endsWith('.pdf')) {
      throw new AppError(
        422,
        'INVALID_DOCUMENT_TYPE',
        'Solo se permite subir la cédula de identidad en formato PDF (application/pdf).',
        [
          {
            field: 'file',
            message: 'El archivo debe ser un PDF con extensión .pdf y tipo application/pdf.',
          },
        ],
      )
    }

    if (!input.buffer || input.buffer.length === 0) {
      throw new AppError(422, 'DOCUMENT_EMPTY', 'El archivo PDF está vacío.')
    }

    if (input.buffer.length > MAX_CEDULA_PDF_BYTES || input.size > MAX_CEDULA_PDF_BYTES) {
      throw new AppError(
        413,
        'FILE_TOO_LARGE',
        'El PDF de la cédula no puede superar los 5 MB.',
      )
    }

    const signature = input.buffer.subarray(0, 5).toString('latin1')
    if (signature !== '%PDF-') {
      throw new AppError(
        422,
        'INVALID_DOCUMENT_CONTENT',
        'El archivo no tiene una estructura PDF válida.',
      )
    }

    const sanitized = originalName
      .replace(/[^a-zA-Z0-9._()\- ]+/g, '_')
      .replace(/\s+/g, ' ')
      .slice(-240)
      .trim()
    const baseName = sanitized || 'cedula-identidad.pdf'
    const displayName = baseName.toLowerCase().endsWith('.pdf') ? baseName : `${baseName}.pdf`

    const storedName = `${memberId}-${Date.now()}-${randomBytes(4).toString('hex')}.pdf`
    const absolutePath = path.join(CEDULA_STORAGE_ROOT, storedName)

    await fs.mkdir(CEDULA_STORAGE_ROOT, { recursive: true })
    await fs.writeFile(absolutePath, input.buffer, { mode: 0o600 })

    const storagePath = path
      .relative(process.cwd(), absolutePath)
      .split(path.sep)
      .join('/')

    let updated: Array<{ uploaded_at: Date | string }>

    try {
      updated = await AppDataSource.query<Array<{ uploaded_at: Date | string }>>(
        `UPDATE core.members
            SET cedula_pdf_path = $3,
                cedula_pdf_name = $4,
                cedula_pdf_size = $5,
                cedula_pdf_uploaded_at = now(),
                version = version + 1,
                updated_at = now()
          WHERE id = $1 AND association_id = $2
          RETURNING cedula_pdf_uploaded_at AS uploaded_at`,
        [memberId, associationId, storagePath, displayName, String(input.buffer.length)],
      )
    } catch (error) {
      await fs.unlink(absolutePath).catch(() => undefined)
      throw error
    }

    const uploaded = updated[0]

    if (!uploaded) {
      await fs.unlink(absolutePath).catch(() => undefined)
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    if (member.cedula_pdf_path && member.cedula_pdf_path !== storagePath) {
      await this.removeStoredCedulaPdf(member.cedula_pdf_path)
    }

    const uploadedRow = uploaded as unknown as Record<string, unknown>
    const uploadedAtValue = (uploadedRow.uploaded_at ??
      uploadedRow.cedula_pdf_uploaded_at) as Date | string | null | undefined

    const dto: MemberCedulaPdfDto = {
      fileName: displayName,
      storagePath,
      url: `${env.API_PREFIX}/members/${memberId}/cedula-pdf`,
      size: String(input.buffer.length),
      uploadedAt: isoDateTime(uploadedAtValue) ?? new Date().toISOString(),
    }

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'member.cedula_pdf_uploaded',
      entitySchema: 'core',
      entityTable: 'members',
      entityId: memberId,
      before: { cedulaPdfPath: member.cedula_pdf_path },
      after: {
        memberCode: member.member_code,
        fileName: dto.fileName,
        storagePath: dto.storagePath,
        size: dto.size,
      },
      reason: 'Carga del PDF de la cédula de identidad del socio',
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return dto
  }

  async getCedulaPdf(
    memberId: string,
    associationId: string,
  ): Promise<{ buffer: Buffer; fileName: string; contentType: string }> {
    const rows = await AppDataSource.query<
      Array<{ id: string; cedula_pdf_path: string | null; cedula_pdf_name: string | null }>
    >(
      `SELECT id, cedula_pdf_path, cedula_pdf_name
         FROM core.members
        WHERE id = $1 AND association_id = $2`,
      [memberId, associationId],
    )
    const row = rows[0]

    if (!row) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    if (!row.cedula_pdf_path) {
      throw new AppError(
        404,
        'CEDULA_PDF_NOT_FOUND',
        'El socio todavía no tiene cargado el PDF de su cédula de identidad.',
      )
    }

    const absolutePath = path.resolve(process.cwd(), row.cedula_pdf_path)
    const root = path.resolve(CEDULA_STORAGE_ROOT)
    const relative = path.relative(root, absolutePath)

    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new AppError(409, 'DOCUMENT_PATH_INVALID', 'La ruta del documento no es válida.')
    }

    try {
      const buffer = await fs.readFile(absolutePath)
      return {
        buffer,
        fileName: row.cedula_pdf_name ?? 'cedula-identidad.pdf',
        contentType: 'application/pdf',
      }
    } catch {
      throw new AppError(
        404,
        'DOCUMENT_FILE_NOT_FOUND',
        'El archivo PDF de la cédula no está disponible en el servidor. Vuelve a cargarlo.',
      )
    }
  }

  private async removeStoredCedulaPdf(storagePath: string): Promise<void> {
    const absolutePath = path.resolve(process.cwd(), storagePath)
    const root = path.resolve(CEDULA_STORAGE_ROOT)
    const relative = path.relative(root, absolutePath)

    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return

    await fs.unlink(absolutePath).catch(() => undefined)
  }
}

export const membersService = new MembersService()
