import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { IsNull, type EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  AttendanceRecord,
  File as FileEntity,
  Fine,
  FinePolicy,
  Meeting,
  MeetingJustification,
} from '../../entities'
import {
  CoreMemberStatus,
  GovernanceFineStatus,
  GovernanceMeetingStatus,
} from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { decryptPii } from '../../utils/crypto'
import type { AuditContext } from '../audit/audit.context'
import { auditService } from '../audit/audit.service'
import { configurationService } from '../configuration/configuration.service'
import { memberFundBalances } from '../finance/ledger.service'
import { centsToMoney, moneyToCents, todayIso } from '../finance/finance.constants'
import { governanceService } from '../governance/governance.service'
import type {
  CreateSecretariatMeetingInput,
  ExonerateSecretariatFineInput,
  PaySecretariatFineInput,
  SecretariatAttendanceBulkInput,
  SecretariatFinesQuery,
  UpdateSecretariatMeetingInput,
} from './secretariat.schema'

/** Directorio raíz de cargas administrativas (por defecto `backend/uploads`). */
const SECRETARIAT_UPLOAD_ROOT =
  process.env.UPLOADS_ROOT?.trim() || path.join(process.cwd(), 'uploads')
const MAX_SECRETARIAT_FILE_BYTES = 5 * 1024 * 1024
const ECUADOR_OFFSET_MS = 5 * 60 * 60 * 1000

const ALLOWED_UPLOAD_TYPES: Record<
  string,
  { extensions: string[]; magic: (buffer: Buffer) => boolean }
> = {
  'application/pdf': {
    extensions: ['.pdf'],
    magic: (buffer) => buffer.subarray(0, 5).toString('ascii') === '%PDF-',
  },
  'image/jpeg': {
    extensions: ['.jpg', '.jpeg'],
    magic: (buffer) =>
      buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff,
  },
  'image/png': {
    extensions: ['.png'],
    magic: (buffer) =>
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a,
  },
}

type ActiveMemberRow = {
  id: string
  member_code: string
  joined_on: string
  status: CoreMemberStatus
  given_names: string
  family_names: string
  identity_type: string | null
  identity_ciphertext: Buffer | null
  identity_last4: string | null
}

type AttendanceRow = {
  id: string
  meeting_id: string
  member_id: string
  status: string
  note: string | null
  substitute_member_id: string | null
  justification_text: string | null
  justification_file_id: string | null
  justification_file_name: string | null
  justification_file_content_type: string | null
  fine_id: string | null
  recorded_by: string
  recorded_at: Date | string
  updated_at: Date | string | null
  substitute_member_code: string | null
  substitute_given_names: string | null
  substitute_family_names: string | null
  fine_amount: string | null
  fine_status: string | null
}

type MeetingRow = {
  id: string
  title: string
  meeting_type: string
  starts_at: Date | string
  ends_at: Date | string | null
  mode: string
  location: string | null
  status: string
  description: string | null
  agenda: unknown
  nature: string | null
  address: string | null
  reference: string | null
  agenda_items: unknown
  attendance_note: string | null
  issued_city: string | null
  issued_date: Date | string | null
  signer_name: string | null
  signer_role: string | null
  has_second_signer: boolean | null
  second_signer_name: string | null
  second_signer_role: string | null
  fine_amount: string | null
  created_at: Date | string | null
  attendance_count: string
  present_count: string
  substitute_count: string
  justified_count: string
  unjustified_count: string
}

type FineRow = {
  id: string
  meeting_id: string
  meeting_title: string
  meeting_starts_at: Date | string | null
  meeting_type: string | null
  member_id: string
  member_code: string
  given_names: string
  family_names: string
  amount: string
  paid_amount: string
  status: string
  reason: string
  waiver_reason: string | null
  created_at: Date | string | null
  approved_at: Date | string | null
  payment_proof_file_id: string | null
  payment_proof_file_name: string | null
  payment_proof_file_content_type: string | null
  attendance_status: string | null
  justification_text: string | null
  attendance_note: string | null
  justification_file_id: string | null
  justification_file_name: string | null
  justification_file_content_type: string | null
  receipt_number: string | null
  received_on: Date | string | null
  payment_method: string | null
  external_reference: string | null
  last_payment_amount: string | null
}

function dateOnly(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function isoDateTime(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const parsed = value instanceof Date ? value : new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

function fullName(row: { given_names: string; family_names: string }): string {
  return `${row.given_names} ${row.family_names}`.trim()
}

function identityTypeLabel(value: string | null | undefined): string | null {
  const normalized = (value ?? '').trim().toLowerCase()
  if (!normalized) return null
  if (normalized.includes('ced')) return 'Cédula'
  if (normalized.includes('pas')) return 'Pasaporte'
  if (normalized.includes('ruc')) return 'RUC'
  return value!.trim()
}

function safeIdentity(row: ActiveMemberRow): string | null {
  if (!row.identity_ciphertext) return null
  try {
    return decryptPii(row.identity_ciphertext)
  } catch {
    return row.identity_last4
  }
}

function yesterdayIso(): string {
  const date = new Date(`${todayIso()}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

function normalizeAttendanceStatus(status: string): string {
  if (status === 'absent' || status === 'late') return 'unjustified_absent'
  return status
}

function normalizeMoney(value: string | number | null | undefined, fallback = '0.00'): string {
  if (value === null || value === undefined || value === '') return fallback
  return centsToMoney(Math.max(moneyToCents(value), 0))
}

/** Ecuador continental (America/Guayaquil) es UTC-5 todo el año, sin horario de verano. */
function meetingDateParts(value: Date | string): { fecha: string; hora: string } {
  const date = value instanceof Date ? value : new Date(value)
  const shifted = new Date(date.getTime() - ECUADOR_OFFSET_MS)
  const pad = (part: number) => String(part).padStart(2, '0')
  return {
    fecha: `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`,
    hora: `${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`,
  }
}

function startsAtFromLocal(fecha: string, hora: string): Date {
  const parsed = new Date(`${fecha}T${hora}:00-05:00`)
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError(422, 'MEETING_DATE_INVALID', 'La fecha u hora de la reunión no son válidas.')
  }
  return parsed
}

function normalizeMeetingType(value: string): 'ORDINARIA' | 'EXTRAORDINARIA' {
  const normalized = value.trim().toLowerCase()
  return normalized.includes('extra') ? 'EXTRAORDINARIA' : 'ORDINARIA'
}

function meetingTypeCode(tipo: 'ORDINARIA' | 'EXTRAORDINARIA'): string {
  return tipo === 'EXTRAORDINARIA' ? 'extraordinary' : 'ordinary'
}

function normalizeConvocationType(value: string | null | undefined): 'ORDINARIA' | 'EXTRAORDINARIA' {
  const normalized = (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
  return normalized.includes('extra') ? 'EXTRAORDINARIA' : 'ORDINARIA'
}

function normalizeAgendaItems(value: unknown): string[] {
  let source = value
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source)
    } catch {
      return []
    }
  }
  if (!Array.isArray(source)) return []
  return source
    .map((item) => {
      if (typeof item === 'string') return item.trim()
      if (item && typeof item === 'object') {
        const record = item as Record<string, unknown>
        const candidate = record.title ?? record.text ?? record.description ?? record.label
        return typeof candidate === 'string' ? candidate.trim() : ''
      }
      return ''
    })
    .filter(Boolean)
}

function meetingEstado(status: string): 'PROGRAMADA' | 'CERRADA' | 'CANCELADA' {
  if (status === GovernanceMeetingStatus.COMPLETED) return 'CERRADA'
  if (status === GovernanceMeetingStatus.CANCELLED) return 'CANCELADA'
  return 'PROGRAMADA'
}

function fineEstado(status: string): 'PENDIENTE' | 'PAGADA' | 'EXONERADA' {
  if (status === GovernanceFineStatus.PAID) return 'PAGADA'
  if (status === GovernanceFineStatus.WAIVED || status === GovernanceFineStatus.CANCELLED) {
    return 'EXONERADA'
  }
  return 'PENDIENTE'
}

class SecretariatService {
  private async activeMemberRows(
    manager: EntityManager,
    associationId: string,
  ): Promise<ActiveMemberRow[]> {
    return manager.query<ActiveMemberRow[]>(
      `SELECT member.id,
              member.member_code,
              member.joined_on::text AS joined_on,
              member.status,
              person.given_names,
              person.family_names,
              person.identity_type,
              person.identity_ciphertext,
              person.identity_last4
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE member.association_id = $1
          AND member.status = 'active'
        ORDER BY person.family_names ASC, person.given_names ASC, member.member_code ASC`,
      [associationId],
    )
  }

  private memberDto(row: ActiveMemberRow) {
    return {
      id: row.id,
      memberCode: row.member_code,
      name: fullName(row),
      joinedOn: dateOnly(row.joined_on),
      status: row.status,
      identityType: row.identity_type,
      identityTypeLabel: identityTypeLabel(row.identity_type),
      identityNumber: safeIdentity(row),
      identityLast4: row.identity_last4,
    }
  }

  /**
   * Lista socios para el selector de Secretaría. Por defecto solo devuelve
   * socios activos; con `includeInactive` incluye al resto (al final y con su
   * estado) únicamente para mostrar el aviso de que no son elegibles para
   * certificados.
   */
  async listActiveMembers(associationId: string, search?: string, includeInactive = false) {
    const manager = AppDataSource.manager
    const rows = includeInactive
      ? await manager.query<ActiveMemberRow[]>(
          `SELECT member.id,
                  member.member_code,
                  member.joined_on::text AS joined_on,
                  member.status,
                  person.given_names,
                  person.family_names,
                  person.identity_type,
                  person.identity_ciphertext,
                  person.identity_last4
             FROM core.members member
             INNER JOIN core.persons person ON person.id = member.person_id
            WHERE member.association_id = $1
            ORDER BY CASE WHEN member.status = 'active' THEN 0 ELSE 1 END,
                     person.family_names ASC,
                     person.given_names ASC,
                     member.member_code ASC`,
          [associationId],
        )
      : await this.activeMemberRows(manager, associationId)
    const term = search?.trim().toLowerCase()
    const filtered = term
      ? rows.filter((row) => {
          const haystack = `${row.member_code} ${fullName(row)}`.toLowerCase()
          return haystack.includes(term)
        })
      : rows
    return filtered.map((row) => this.memberDto(row))
  }

  async getMemberCertificate(associationId: string, memberId: string) {
    const manager = AppDataSource.manager
    const rows = await manager.query<
      Array<
        ActiveMemberRow & {
          association_display_name: string
          association_legal_name: string
          currency: string
        }
      >
    >(
      `SELECT member.id,
              member.member_code,
              member.joined_on::text AS joined_on,
              member.status,
              person.given_names,
              person.family_names,
              person.identity_type,
              person.identity_ciphertext,
              person.identity_last4,
              association.display_name AS association_display_name,
              association.legal_name AS association_legal_name,
              association.currency
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN core.associations association ON association.id = member.association_id
        WHERE member.id = $1 AND member.association_id = $2`,
      [memberId, associationId],
    )
    const member = rows[0]
    if (!member) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }
    if (member.status !== CoreMemberStatus.ACTIVE) {
      throw new AppError(
        409,
        'MEMBER_NOT_ACTIVE',
        'El Certificado de Socio Activo solo puede emitirse para socios en estado Activo.',
      )
    }

    const [dueRows, fineRows, loanRows, balances] = await Promise.all([
      manager.query<
        Array<{
          pending_count: string
          overdue_count: string
          pending_amount: string
        }>
      >(
        `SELECT
           COUNT(*) FILTER (
             WHERE due.status NOT IN ('waived', 'cancelled')
               AND due.paid_amount < due.expected_amount
           )::text AS pending_count,
           COUNT(*) FILTER (
             WHERE due.status NOT IN ('waived', 'cancelled')
               AND due.paid_amount < due.expected_amount
               AND due.due_on < CURRENT_DATE
           )::text AS overdue_count,
           COALESCE(SUM(GREATEST(due.expected_amount - due.paid_amount, 0)) FILTER (
             WHERE due.status NOT IN ('waived', 'cancelled')
           ), 0)::text AS pending_amount
          FROM savings.contribution_dues due
         WHERE due.member_id = $1`,
        [memberId],
      ),
      manager.query<
        Array<{ pending_count: string; pending_amount: string }>
      >(
        `SELECT
           COUNT(*) FILTER (
             WHERE fine.status NOT IN ('paid', 'waived', 'cancelled')
               AND fine.paid_amount < fine.amount
           )::text AS pending_count,
           COALESCE(SUM(fine.amount - fine.paid_amount) FILTER (
             WHERE fine.status NOT IN ('paid', 'waived', 'cancelled')
           ), 0)::text AS pending_amount
          FROM governance.fines fine
          INNER JOIN governance.meetings meeting ON meeting.id = fine.meeting_id
         WHERE fine.member_id = $1 AND meeting.association_id = $2`,
        [memberId, associationId],
      ),
      manager.query<Array<{ active_count: string; outstanding: string }>>(
        `SELECT COUNT(*)::text AS active_count,
                COALESCE(SUM(principal_outstanding + interest_outstanding), 0)::text AS outstanding
           FROM credit.loans
          WHERE member_id = $1
            AND status IN ('active', 'overdue', 'pending_disbursement')`,
        [memberId],
      ),
      memberFundBalances(manager, memberId),
    ])

    const pendingDuesCount = Number(dueRows[0]?.pending_count ?? 0)
    const overdueDuesCount = Number(dueRows[0]?.overdue_count ?? 0)
    const pendingFinesCount = Number(fineRows[0]?.pending_count ?? 0)
    const pendingFinesAmount = fineRows[0]?.pending_amount ?? '0.00'
    const isUpToDate = overdueDuesCount === 0 && pendingFinesCount === 0
    const issuedOn = todayIso()
    const certificateNumber = `CERT-${member.member_code}-${issuedOn.replace(/-/g, '')}`

    return {
      certificateNumber,
      issuedOn,
      association: {
        displayName: member.association_display_name,
        legalName: member.association_legal_name,
        currency: member.currency,
      },
      member: {
        id: member.id,
        memberCode: member.member_code,
        name: fullName(member),
        identityType: member.identity_type,
        identityTypeLabel: identityTypeLabel(member.identity_type),
        identityNumber: safeIdentity(member),
        identityLast4: member.identity_last4,
        joinedOn: dateOnly(member.joined_on),
        status: member.status,
      },
      isUpToDate,
      statusLabel: isUpToDate ? 'AL DÍA' : 'CON PENDIENTES',
      summary: {
        pendingDuesCount,
        overdueDuesCount,
        pendingDuesAmount: dueRows[0]?.pending_amount ?? '0.00',
        pendingFinesCount,
        pendingFinesAmount,
        activeLoansCount: Number(loanRows[0]?.active_count ?? 0),
        loanOutstanding: loanRows[0]?.outstanding ?? '0.00',
        certificatesBalance: balances.certificates,
        annualSavingsBalance: balances.voluntary,
        ordinarySavingsBalance: balances.ordinary,
        totalSavingsBalance: balances.total,
      },
      signatures: {
        president: 'Presidente/a de la Caja de Ahorro',
        secretary: 'Secretario/a de la Caja de Ahorro',
      },
    }
  }

  private async configuredFineAmount(
    manager: EntityManager,
    associationId: string,
  ): Promise<string> {
    const configuration = await configurationService.getOrCreate(manager, associationId)
    return normalizeMoney(configuration.montoMultaInasistenciaReunion, '5.00')
  }

  private async meetingRows(
    manager: EntityManager,
    associationId: string,
    meetingId?: string,
  ): Promise<MeetingRow[]> {
    const params: unknown[] = [associationId]
    const filter = meetingId ? 'AND meeting.id = $2' : ''
    if (meetingId) params.push(meetingId)

    return manager.query<MeetingRow[]>(
      `SELECT meeting.id,
              meeting.title,
              meeting.meeting_type,
              meeting.starts_at,
              meeting.ends_at,
              meeting.mode,
              meeting.location,
              meeting.status::text AS status,
              meeting.description,
              meeting.agenda,
              meeting.nature,
              meeting.address,
              meeting.reference,
              meeting.agenda_items,
              meeting.attendance_note,
              meeting.issued_city,
              meeting.issued_date,
              meeting.signer_name,
              meeting.signer_role,
              meeting.has_second_signer,
              meeting.second_signer_name,
              meeting.second_signer_role,
              meeting.fine_amount::text AS fine_amount,
              meeting.created_at,
              (
                SELECT COUNT(*)::text
                  FROM governance.attendance_records record
                 WHERE record.meeting_id = meeting.id
              ) AS attendance_count,
              (
                SELECT COUNT(*)::text
                  FROM governance.attendance_records record
                 WHERE record.meeting_id = meeting.id
                   AND record.status = 'present'
              ) AS present_count,
              (
                SELECT COUNT(*)::text
                  FROM governance.attendance_records record
                 WHERE record.meeting_id = meeting.id
                   AND record.status = 'present_substitute'
              ) AS substitute_count,
              (
                SELECT COUNT(*)::text
                  FROM governance.attendance_records record
                 WHERE record.meeting_id = meeting.id
                   AND record.status = 'justified'
              ) AS justified_count,
              (
                SELECT COUNT(*)::text
                  FROM governance.attendance_records record
                 WHERE record.meeting_id = meeting.id
                   AND record.status IN ('unjustified_absent', 'absent', 'late')
              ) AS unjustified_count
         FROM governance.meetings meeting
        WHERE meeting.association_id = $1
          ${filter}
        ORDER BY meeting.starts_at DESC, meeting.created_at DESC`,
      params,
    )
  }

  private meetingDto(row: MeetingRow, configuredFineAmount: string) {
    const { fecha, hora } = meetingDateParts(row.starts_at)
    const tipo = normalizeMeetingType(row.meeting_type)
    const hasCustomFineAmount = row.fine_amount !== null && row.fine_amount !== undefined
    const fineAmount = hasCustomFineAmount
      ? normalizeMoney(row.fine_amount)
      : configuredFineAmount
    const present = Number(row.present_count ?? 0)
    const substitute = Number(row.substitute_count ?? 0)
    const justified = Number(row.justified_count ?? 0)
    const unjustified = Number(row.unjustified_count ?? 0)
    const agendaItems = normalizeAgendaItems(row.agenda_items)
    const fallbackAgenda = normalizeAgendaItems(row.agenda)

    return {
      id: row.id,
      title: row.title,
      meetingType: row.meeting_type,
      tipo,
      tipoLabel: tipo === 'EXTRAORDINARIA' ? 'Extraordinaria' : 'Ordinaria',
      type: tipo === 'EXTRAORDINARIA' ? 'Extraordinaria' : 'Ordinaria',
      fecha,
      hora,
      startsAt: isoDateTime(row.starts_at),
      endsAt: isoDateTime(row.ends_at),
      mode: row.mode,
      location: row.location,
      place: row.location,
      nature: row.nature,
      address: row.address,
      reference: row.reference,
      agendaItems: agendaItems.length > 0 ? agendaItems : fallbackAgenda,
      attendanceNote: row.attendance_note,
      issuedCity: row.issued_city,
      issuedDate: dateOnly(row.issued_date),
      signerName: row.signer_name,
      signerRole: row.signer_role,
      hasSecondSigner: Boolean(row.has_second_signer),
      secondSignerName: row.second_signer_name,
      secondSignerRole: row.second_signer_role,
      status: row.status,
      estado: meetingEstado(row.status),
      description: row.description,
      fineAmount,
      configuredFineAmount,
      hasCustomFineAmount,
      createdAt: isoDateTime(row.created_at),
      attendanceCount: present + substitute + justified + unjustified,
      attendanceSummary: {
        present,
        substitute,
        justified,
        unjustified,
        total: present + substitute + justified + unjustified,
      },
    }
  }

  async listMeetings(associationId: string) {
    const manager = AppDataSource.manager
    const [rows, configuredFineAmount] = await Promise.all([
      this.meetingRows(manager, associationId),
      this.configuredFineAmount(manager, associationId),
    ])
    return rows.map((row) => this.meetingDto(row, configuredFineAmount))
  }

  async getMeeting(associationId: string, meetingId: string) {
    const manager = AppDataSource.manager
    const [rows, configuredFineAmount] = await Promise.all([
      this.meetingRows(manager, associationId, meetingId),
      this.configuredFineAmount(manager, associationId),
    ])
    const row = rows[0]
    if (!row) {
      throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe en esta organización.')
    }
    return this.meetingDto(row, configuredFineAmount)
  }

  async createMeeting(
    associationId: string,
    input: CreateSecretariatMeetingInput,
    context: AuditContext,
  ) {
    if (!context.actorUserId) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }
    const startsAt = startsAtFromLocal(input.fecha, input.hora)

    const meetingId = await AppDataSource.transaction(async (manager) => {
      const configuredFineAmount = await this.configuredFineAmount(manager, associationId)
      const requestedFine =
        input.montoMulta !== undefined && input.montoMulta !== null
          ? normalizeMoney(input.montoMulta)
          : null
      // Solo se guarda una multa especial cuando difiere del valor configurado
      // en Parámetros de la Caja; si coincide, la reunión usa el valor vigente.
      const fineAmount =
        requestedFine !== null &&
        moneyToCents(requestedFine) !== moneyToCents(configuredFineAmount)
          ? requestedFine
          : null
      const tipo = input.tipo ?? normalizeConvocationType(input.type)
      const now = new Date()
      const place = (input.lugar ?? input.place)?.trim() || null
      const agendaItems = normalizeAgendaItems(input.agendaItems)
      const hasSecondSigner = Boolean(input.hasSecondSigner)

      const meeting = await manager.save(
        manager.create(Meeting, {
          associationId,
          organizerMemberId: null,
          title: input.titulo,
          meetingType: meetingTypeCode(tipo),
          startsAt,
          endsAt: null,
          mode: 'in_person',
          location: place,
          description: input.descripcion?.trim() || null,
          agenda: agendaItems,
          nature: input.nature?.trim() || null,
          address: input.address?.trim() || null,
          reference: input.reference?.trim() || null,
          agendaItems,
          attendanceNote: input.attendanceNote?.trim() || null,
          issuedCity: input.issuedCity?.trim() || null,
          issuedDate: input.issuedDate?.trim() || null,
          signerName: input.signerName?.trim() || null,
          signerRole: input.signerRole?.trim() || null,
          hasSecondSigner,
          secondSignerName: hasSecondSigner ? input.secondSignerName?.trim() || null : null,
          secondSignerRole: hasSecondSigner ? input.secondSignerRole?.trim() || null : null,
          confirmationDeadline: null,
          status: GovernanceMeetingStatus.PUBLISHED,
          publishedAt: now,
          createdBy: context.actorUserId!,
          fineAmount,
        }),
      )

      // Convoca a todo el padrón activo para que la reunión sea visible en la
      // hoja de asistencia, el Portal de Socios y los flujos de Gobernanza.
      await manager.query(
        `INSERT INTO governance.meeting_invitees (meeting_id, member_id, invited_at)
         SELECT $1, member.id, now()
           FROM core.members member
          WHERE member.association_id = $2
            AND member.status = 'active'
         ON CONFLICT (meeting_id, member_id) DO NOTHING`,
        [meeting.id, associationId],
      )

      return meeting.id
    })

    const created = await this.getMeeting(associationId, meetingId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.secretariat_meeting_created',
      entitySchema: 'governance',
      entityTable: 'meetings',
      entityId: meetingId,
      after: {
        title: created.title,
        tipo: created.tipo,
        fecha: created.fecha,
        hora: created.hora,
        estado: created.estado,
        fineAmount: created.fineAmount,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return created
  }

  async updateMeeting(
    associationId: string,
    meetingId: string,
    input: UpdateSecretariatMeetingInput,
    context: AuditContext,
  ) {
    if (!context.actorUserId) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }
    const before = await this.getMeeting(associationId, meetingId)

    await AppDataSource.transaction(async (manager) => {
      const meeting = await manager.findOne(Meeting, {
        where: { id: meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!meeting) {
        throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe en esta organización.')
      }
      if (
        meeting.status === GovernanceMeetingStatus.COMPLETED ||
        meeting.status === GovernanceMeetingStatus.CANCELLED
      ) {
        throw new AppError(
          409,
          'MEETING_NOT_EDITABLE',
          'Una reunión cerrada o cancelada ya no puede editarse.',
        )
      }

      const currentDate = meetingDateParts(meeting.startsAt)
      const nextFecha = input.fecha ?? currentDate.fecha
      const nextIssuedDate =
        input.issuedDate !== undefined ? input.issuedDate : dateOnly(meeting.issuedDate)
      if (nextIssuedDate && nextIssuedDate > nextFecha) {
        throw new AppError(
          422,
          'CONVOCATION_ISSUED_AFTER_MEETING',
          'La fecha de emisión no puede ser posterior a la fecha de la asamblea.',
        )
      }

      if (input.fecha !== undefined || input.hora !== undefined) {
        meeting.startsAt = startsAtFromLocal(nextFecha, input.hora ?? currentDate.hora)
      }
      if (input.titulo !== undefined) meeting.title = input.titulo
      if (input.tipo !== undefined || input.type !== undefined) {
        meeting.meetingType = meetingTypeCode(input.tipo ?? input.type ?? 'ORDINARIA')
      }
      if (input.lugar !== undefined || input.place !== undefined) {
        const nextPlace = input.lugar !== undefined ? input.lugar : input.place
        meeting.location = nextPlace?.trim() || null
      }
      if (input.descripcion !== undefined) meeting.description = input.descripcion?.trim() || null
      if (input.nature !== undefined) meeting.nature = input.nature?.trim() || null
      if (input.address !== undefined) meeting.address = input.address?.trim() || null
      if (input.reference !== undefined) meeting.reference = input.reference?.trim() || null
      if (input.agendaItems !== undefined) {
        const agendaItems = normalizeAgendaItems(input.agendaItems)
        meeting.agendaItems = agendaItems
        meeting.agenda = agendaItems
      }
      if (input.attendanceNote !== undefined) {
        meeting.attendanceNote = input.attendanceNote?.trim() || null
      }
      if (input.issuedCity !== undefined) meeting.issuedCity = input.issuedCity?.trim() || null
      if (input.issuedDate !== undefined) meeting.issuedDate = input.issuedDate?.trim() || null
      if (input.signerName !== undefined) meeting.signerName = input.signerName?.trim() || null
      if (input.signerRole !== undefined) meeting.signerRole = input.signerRole?.trim() || null
      if (input.hasSecondSigner !== undefined) {
        meeting.hasSecondSigner = Boolean(input.hasSecondSigner)
      }
      if (input.secondSignerName !== undefined) {
        meeting.secondSignerName = meeting.hasSecondSigner
          ? input.secondSignerName?.trim() || null
          : null
      }
      if (input.secondSignerRole !== undefined) {
        meeting.secondSignerRole = meeting.hasSecondSigner
          ? input.secondSignerRole?.trim() || null
          : null
      }
      if (input.hasSecondSigner !== undefined && !meeting.hasSecondSigner) {
        meeting.secondSignerName = null
        meeting.secondSignerRole = null
      }

      if (input.montoMulta !== undefined) {
        const configuredFineAmount = await this.configuredFineAmount(manager, associationId)
        const requestedFine =
          input.montoMulta === null
            ? configuredFineAmount
            : normalizeMoney(input.montoMulta)
        const isCustom =
          moneyToCents(requestedFine) !== moneyToCents(configuredFineAmount)
        meeting.fineAmount = isCustom ? requestedFine : null
        // Mantiene sincronizadas las multas aún no pagadas de esta reunión.
        await manager.query(
          `UPDATE governance.fines
              SET amount = $1
            WHERE meeting_id = $2
              AND paid_amount = 0
              AND status IN ('proposed', 'pending_approval', 'approved')`,
          [requestedFine, meetingId],
        )
      }

      await manager.save(meeting)
    })

    const after = await this.getMeeting(associationId, meetingId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.secretariat_meeting_updated',
      entitySchema: 'governance',
      entityTable: 'meetings',
      entityId: meetingId,
      before: {
        title: before.title,
        tipo: before.tipo,
        fecha: before.fecha,
        hora: before.hora,
        fineAmount: before.fineAmount,
      },
      after: {
        title: after.title,
        tipo: after.tipo,
        fecha: after.fecha,
        hora: after.hora,
        fineAmount: after.fineAmount,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async closeMeeting(associationId: string, meetingId: string, context: AuditContext) {
    if (!context.actorUserId) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }
    const before = await this.getMeeting(associationId, meetingId)

    await AppDataSource.transaction(async (manager) => {
      const meeting = await manager.findOne(Meeting, {
        where: { id: meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!meeting) {
        throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe en esta organización.')
      }
      if (meeting.status === GovernanceMeetingStatus.COMPLETED) return
      if (meeting.status === GovernanceMeetingStatus.CANCELLED) {
        throw new AppError(
          409,
          'MEETING_CANCELLED',
          'Una reunión cancelada no puede cerrarse.',
        )
      }
      meeting.status = GovernanceMeetingStatus.COMPLETED
      await manager.save(meeting)
    })

    const after = await this.getMeeting(associationId, meetingId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.secretariat_meeting_closed',
      entitySchema: 'governance',
      entityTable: 'meetings',
      entityId: meetingId,
      before: { estado: before.estado, status: before.status },
      after: { estado: after.estado, status: after.status },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  private async attendanceRows(
    manager: EntityManager,
    meetingId: string,
  ): Promise<AttendanceRow[]> {
    return manager.query<AttendanceRow[]>(
      `SELECT record.id,
              record.meeting_id,
              record.member_id,
              record.status,
              record.note,
              record.substitute_member_id,
              record.justification_text,
              record.justification_file_id,
              just_file.original_filename AS justification_file_name,
              just_file.content_type AS justification_file_content_type,
              record.fine_id,
              record.recorded_by,
              record.recorded_at,
              record.updated_at,
              substitute.member_code AS substitute_member_code,
              substitute_person.given_names AS substitute_given_names,
              substitute_person.family_names AS substitute_family_names,
              fine.amount::text AS fine_amount,
              fine.status::text AS fine_status
         FROM governance.attendance_records record
         LEFT JOIN core.members substitute ON substitute.id = record.substitute_member_id
         LEFT JOIN core.persons substitute_person ON substitute_person.id = substitute.person_id
         LEFT JOIN governance.fines fine ON fine.id = record.fine_id
         LEFT JOIN documents.files just_file ON just_file.id = record.justification_file_id
        WHERE record.meeting_id = $1`,
      [meetingId],
    )
  }

  private async associationHeader(manager: EntityManager, associationId: string) {
    const rows = await manager.query<
      Array<{ display_name: string; legal_name: string; currency: string; timezone: string }>
    >(
      `SELECT display_name, legal_name, currency, timezone
         FROM core.associations WHERE id = $1`,
      [associationId],
    )
    return {
      displayName: rows[0]?.display_name ?? 'Caja de Ahorro',
      legalName: rows[0]?.legal_name ?? 'Caja de Ahorro',
      currency: rows[0]?.currency ?? 'USD',
      timezone: rows[0]?.timezone ?? 'America/Guayaquil',
    }
  }

  private attendanceDto(row: AttendanceRow) {
    return {
      id: row.id,
      meetingId: row.meeting_id,
      memberId: row.member_id,
      status: normalizeAttendanceStatus(row.status),
      note: row.note,
      substituteMemberId: row.substitute_member_id,
      substituteMember: row.substitute_member_id
        ? {
            id: row.substitute_member_id,
            memberCode: row.substitute_member_code,
            name: `${row.substitute_given_names ?? ''} ${row.substitute_family_names ?? ''}`.trim(),
          }
        : null,
      justificationText: row.justification_text,
      justificationFile: row.justification_file_id
        ? {
            id: row.justification_file_id,
            fileName: row.justification_file_name ?? 'archivo',
            contentType: row.justification_file_content_type ?? 'application/octet-stream',
            url: `/secretariat/files/${row.justification_file_id}`,
          }
        : null,
      fineId: row.fine_id,
      fineAmount: row.fine_amount,
      fineStatus: row.fine_status,
      recordedBy: row.recorded_by,
      recordedAt: isoDateTime(row.recorded_at),
      updatedAt: isoDateTime(row.updated_at),
    }
  }

  async getAttendanceSheet(associationId: string, meetingId: string) {
    const manager = AppDataSource.manager
    const meeting = await this.getMeeting(associationId, meetingId)
    const members = await this.activeMemberRows(manager, associationId)
    const attendance = await this.attendanceRows(manager, meetingId)
    const attendanceByMember = new Map(attendance.map((record) => [record.member_id, record]))

    return {
      generatedAt: new Date().toISOString(),
      association: await this.associationHeader(manager, associationId),
      meeting,
      members: members.map((member) => ({
        ...this.memberDto(member),
        attendance: attendanceByMember.has(member.id)
          ? this.attendanceDto(attendanceByMember.get(member.id)!)
          : null,
      })),
    }
  }

  async getAttendance(associationId: string, meetingId: string) {
    const manager = AppDataSource.manager
    const meeting = await this.getMeeting(associationId, meetingId)
    const members = await this.activeMemberRows(manager, associationId)
    const records = await this.attendanceRows(manager, meetingId)
    const byMember = new Map(records.map((record) => [record.member_id, record]))

    return {
      meeting,
      members: members.map((member) => ({
        ...this.memberDto(member),
        attendance: byMember.has(member.id) ? this.attendanceDto(byMember.get(member.id)!) : null,
      })),
    }
  }

  /**
   * Garantiza una política de multas vigente y habilitada para la asociación.
   * No altera el monto de la política cuando una reunión tiene una multa
   * especial: el monto aplicable se guarda en cada multa generada.
   */
  private async ensureActiveFinePolicy(
    manager: EntityManager,
    associationId: string,
    configuredFineAmount: string,
    actorUserId: string | null,
    context: AuditContext,
  ): Promise<FinePolicy> {
    const today = todayIso()
    const current = await manager
      .createQueryBuilder(FinePolicy, 'policy')
      .where('policy.associationId = :associationId', { associationId })
      .andWhere('policy.effectiveFrom <= :today', { today })
      .andWhere('(policy.effectiveTo IS NULL OR policy.effectiveTo >= :today)', { today })
      .orderBy('policy.version', 'DESC')
      .getOne()

    if (current && current.enabled) {
      return current
    }

    const maxRows = await manager.query<Array<{ version: number }>>(
      `SELECT COALESCE(MAX(version), 0)::int AS version
         FROM governance.fine_policies
        WHERE association_id = $1`,
      [associationId],
    )
    const nextVersion = Number(maxRows[0]?.version ?? 0) + 1
    const existingTypes = Array.isArray(current?.mandatoryMeetingTypes)
      ? (current!.mandatoryMeetingTypes as unknown[]).filter(
          (item): item is string => typeof item === 'string',
        )
      : []
    const mandatoryMeetingTypes =
      existingTypes.length > 0
        ? existingTypes
        : ['assembly', 'extraordinary', 'ordinary', 'general', 'directiva']

    const created = await manager.save(
      manager.create(FinePolicy, {
        associationId,
        version: nextVersion,
        enabled: true,
        fineAmount: configuredFineAmount,
        mandatoryMeetingTypes,
        justificationDays: current?.justificationDays ?? 3,
        requiresApproval: false,
        effectiveFrom: today,
        effectiveTo: null,
        approvedBy: actorUserId,
      }),
    )

    await manager.query(
      `UPDATE governance.fine_policies
          SET effective_to = $1
        WHERE association_id = $2
          AND id <> $3
          AND effective_to IS NULL`,
      [yesterdayIso(), associationId, created.id],
    )

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.fine_policy_synced_from_configuration',
      entitySchema: 'governance',
      entityTable: 'fine_policies',
      entityId: created.id,
      before: current
        ? { version: current.version, fineAmount: current.fineAmount, enabled: current.enabled }
        : null,
      after: {
        version: created.version,
        fineAmount: created.fineAmount,
        enabled: created.enabled,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return created
  }

  private async assertFilesExist(
    manager: EntityManager,
    associationId: string,
    fileIds: Array<string | null | undefined>,
  ): Promise<void> {
    const unique = [...new Set(fileIds.filter((id): id is string => Boolean(id)))]
    if (unique.length === 0) return
    const rows = await manager.query<Array<{ id: string }>>(
      `SELECT id
         FROM documents.files
        WHERE association_id = $1
          AND deleted_at IS NULL
          AND id = ANY($2::uuid[])`,
      [associationId, unique],
    )
    if (rows.length !== unique.length) {
      throw new AppError(
        422,
        'FILE_NOT_FOUND',
        'Uno o más archivos adjuntos no existen en esta organización.',
        [{ field: 'files', message: 'Verifica los archivos adjuntos seleccionados.' }],
      )
    }
  }

  async recordAttendance(
    associationId: string,
    meetingId: string,
    input: SecretariatAttendanceBulkInput,
    context: AuditContext,
  ) {
    if (!context.actorUserId) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }
    const actorUserId = context.actorUserId

    const result = await AppDataSource.transaction(async (manager) => {
      const meeting = await manager.findOne(Meeting, {
        where: { id: meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!meeting) {
        throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe en esta organización.')
      }
      if (meeting.status === GovernanceMeetingStatus.CANCELLED) {
        throw new AppError(
          409,
          'MEETING_CANCELLED',
          'No puede registrarse asistencia en una reunión cancelada.',
        )
      }
      // Si la reunión estaba en borrador (creada desde Gobernanza), al tomar
      // asistencia desde Secretaría se programa automáticamente.
      if (meeting.status === GovernanceMeetingStatus.DRAFT) {
        meeting.status = GovernanceMeetingStatus.PUBLISHED
        meeting.publishedAt = meeting.publishedAt ?? new Date()
        await manager.save(meeting)
      }

      const activeMembers = await this.activeMemberRows(manager, associationId)
      const activeIds = new Set(activeMembers.map((member) => member.id))
      const recordMemberIds = input.records.map((record) => record.memberId)
      const missingMembers = recordMemberIds.filter((id) => !activeIds.has(id))
      if (missingMembers.length > 0) {
        throw new AppError(
          422,
          'ATTENDANCE_MEMBER_NOT_ACTIVE',
          'Solo pueden registrarse socios activos de la institución.',
          [{ field: 'records', message: missingMembers.join(', ') }],
        )
      }

      for (const record of input.records) {
        if (
          record.status === 'present_substitute' &&
          (!record.substituteMemberId || !activeIds.has(record.substituteMemberId))
        ) {
          throw new AppError(
            422,
            'ATTENDANCE_SUBSTITUTE_NOT_ACTIVE',
            'El sustituto debe ser un socio activo de la institución.',
            [
              {
                field: 'substituteMemberId',
                message: `El sustituto indicado para el socio ${record.memberId} no está activo.`,
              },
            ],
          )
        }
      }

      await this.assertFilesExist(
        manager,
        associationId,
        input.records.map((record) => record.justificationFileId),
      )

      const configuredFine = await this.configuredFineAmount(manager, associationId)
      const meetingFine =
        meeting.fineAmount !== null && meeting.fineAmount !== undefined
          ? normalizeMoney(meeting.fineAmount, configuredFine)
          : configuredFine
      const fineAmountCents = moneyToCents(meetingFine)
      const needsFine =
        fineAmountCents > 0 &&
        input.records.some((record) => record.status === 'unjustified_absent')
      const finePolicy = needsFine
        ? await this.ensureActiveFinePolicy(
            manager,
            associationId,
            configuredFine,
            actorUserId,
            context,
          )
        : null

      // La FK compuesta de asistencia/multas exige que el socio esté en
      // meeting_invitees. Secretaría trabaja con todo el padrón activo, así que
      // se asegura la invitación sin borrar invitados existentes.
      await manager.query(
        `INSERT INTO governance.meeting_invitees (meeting_id, member_id, invited_at)
         SELECT $1, member.id, now()
           FROM core.members member
          WHERE member.association_id = $2
            AND member.id = ANY($3::uuid[])
         ON CONFLICT (meeting_id, member_id) DO NOTHING`,
        [meetingId, associationId, recordMemberIds],
      )

      for (const record of input.records) {
        let existing = await manager.findOne(AttendanceRecord, {
          where: { meetingId, memberId: record.memberId },
          lock: { mode: 'pessimistic_write' },
        })

        let fineId = existing?.fineId ?? null

        // Si la falta injustificada se corrige, se exonera la multa automática
        // generada por Secretaría siempre que aún no haya sido pagada.
        if (record.status !== 'unjustified_absent' && existing?.fineId) {
          const linkedFine = await manager.findOne(Fine, {
            where: { id: existing.fineId },
            lock: { mode: 'pessimistic_write' },
          })
          if (
            linkedFine &&
            moneyToCents(linkedFine.paidAmount) === 0 &&
            linkedFine.status !== GovernanceFineStatus.PAID &&
            linkedFine.status !== GovernanceFineStatus.WAIVED &&
            linkedFine.status !== GovernanceFineStatus.CANCELLED
          ) {
            linkedFine.status = GovernanceFineStatus.WAIVED
            linkedFine.approvedBy = actorUserId
            linkedFine.approvedAt = new Date()
            linkedFine.waiverReason = 'Exonerada por corrección de asistencia'
            linkedFine.reason = `${linkedFine.reason} · Exonerada por corrección de asistencia`
            await manager.save(linkedFine)
          }
          fineId = null
        }

        if (record.status === 'unjustified_absent' && fineAmountCents > 0 && finePolicy) {
          let fine = await manager.findOne(Fine, {
            where: { meetingId, memberId: record.memberId },
            lock: { mode: 'pessimistic_write' },
          })

          if (!fine) {
            fine = await manager.save(
              manager.create(Fine, {
                finePolicyId: finePolicy.id,
                meetingId,
                memberId: record.memberId,
                justificationId: null,
                amount: meetingFine,
                paidAmount: '0.00',
                status: GovernanceFineStatus.APPROVED,
                reason: `Falta injustificada a la reunión "${meeting.title}" (${meeting.meetingType}). Generada automáticamente por Secretaría.`,
                proposedBy: actorUserId,
                approvedBy: actorUserId,
                approvedAt: new Date(),
                waiverReason: null,
                paymentProofFileId: null,
              }),
            )
          } else if (
            fine.status === GovernanceFineStatus.WAIVED ||
            fine.status === GovernanceFineStatus.CANCELLED
          ) {
            fine.status = GovernanceFineStatus.APPROVED
            fine.finePolicyId = finePolicy.id
            fine.amount = meetingFine
            fine.waiverReason = null
            fine.approvedBy = actorUserId
            fine.approvedAt = new Date()
            await manager.save(fine)
          } else if (
            moneyToCents(fine.paidAmount) === 0 &&
            moneyToCents(fine.amount) !== moneyToCents(meetingFine) &&
            fine.status !== GovernanceFineStatus.PAID
          ) {
            fine.amount = meetingFine
            fine.finePolicyId = finePolicy.id
            await manager.save(fine)
          }

          fineId = fine.id
        } else if (record.status === 'unjustified_absent') {
          fineId = null
        }

        const justificationText =
          record.status === 'justified' ? record.justificationText?.trim() ?? null : null
        const justificationFileId =
          record.status === 'justified' ? record.justificationFileId ?? null : null

        if (!existing) {
          existing = manager.create(AttendanceRecord, {
            meetingId,
            memberId: record.memberId,
            status: record.status,
            note: record.note?.trim() || null,
            substituteMemberId: record.substituteMemberId ?? null,
            justificationText,
            justificationFileId,
            fineId,
            recordedBy: actorUserId,
            recordedAt: new Date(),
          })
        } else {
          existing.status = record.status
          existing.note = record.note?.trim() || existing.note
          existing.substituteMemberId = record.substituteMemberId ?? null
          existing.justificationText = justificationText
          existing.justificationFileId = justificationFileId
          existing.fineId = fineId
          existing.recordedBy = actorUserId
          existing.recordedAt = new Date()
        }
        await manager.save(existing)
      }

      return { recorded: input.records.length }
    })

    const after = await this.getAttendance(associationId, meetingId)

    await auditService.record({
      associationId,
      actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.secretariat_attendance_recorded',
      entitySchema: 'governance',
      entityTable: 'attendance_records',
      entityId: meetingId,
      after: {
        meetingId,
        recorded: result.recorded,
        records: input.records.map((record) => ({
          memberId: record.memberId,
          status: record.status,
          substituteMemberId: record.substituteMemberId ?? null,
          hasJustificationFile: Boolean(record.justificationFileId),
        })),
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  // ------------------------------ Archivos adjuntos -------------------------

  async uploadFile(
    associationId: string,
    input: {
      buffer: Buffer
      originalName: string
      contentType: string
      size: number
    },
    context: AuditContext,
  ) {
    if (!context.actorUserId) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }

    const rawType = (input.contentType || '').trim().toLowerCase()
    const normalizedType = rawType === 'image/jpg' ? 'image/jpeg' : rawType
    const rule = ALLOWED_UPLOAD_TYPES[normalizedType]
    if (!rule) {
      throw new AppError(
        422,
        'INVALID_FILE_TYPE',
        'Solo se permiten archivos PDF o imágenes JPG/PNG como comprobante o justificativo.',
      )
    }
    const extension = path.extname(input.originalName || '').toLowerCase()
    if (!rule.extensions.includes(extension)) {
      throw new AppError(
        422,
        'INVALID_FILE_TYPE',
        'La extensión del archivo no corresponde a un PDF, JPG o PNG válido.',
      )
    }
    if (!input.buffer || input.buffer.length === 0) {
      throw new AppError(422, 'FILE_EMPTY', 'El archivo está vacío.')
    }
    if (input.buffer.length > MAX_SECRETARIAT_FILE_BYTES) {
      throw new AppError(413, 'FILE_TOO_LARGE', 'El archivo no puede superar los 5 MB.')
    }
    if (!rule.magic(input.buffer)) {
      throw new AppError(
        422,
        'INVALID_FILE_CONTENT',
        'El contenido del archivo no corresponde al formato declarado.',
      )
    }

    const safeName =
      path
        .basename(input.originalName)
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .slice(-160) || 'archivo'
    const objectKey = `secretariat/${randomBytes(16).toString('hex')}-${safeName}`
    const absolutePath = path.join(SECRETARIAT_UPLOAD_ROOT, objectKey)
    await fs.mkdir(path.dirname(absolutePath), { recursive: true })
    await fs.writeFile(absolutePath, input.buffer)

    const sha256 = createHash('sha256').update(input.buffer).digest('hex')
    const retention = new Date()
    retention.setUTCFullYear(retention.getUTCFullYear() + 7)

    const created = await AppDataSource.manager.save(
      AppDataSource.manager.create(FileEntity, {
        associationId,
        ownerMemberId: null,
        uploadedBy: context.actorUserId,
        objectKey,
        originalFilename: input.originalName.trim() || safeName,
        contentType: normalizedType,
        byteSize: String(input.buffer.length),
        sha256,
        classification: 'confidential',
        malwareScanStatus: 'clean',
        encryptionKeyRef: null,
        retentionUntil: retention.toISOString().slice(0, 10),
        deletedAt: null,
      }),
    )

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.secretariat_file_uploaded',
      entitySchema: 'documents',
      entityTable: 'files',
      entityId: created.id,
      after: {
        fileName: created.originalFilename,
        contentType: created.contentType,
        byteSize: created.byteSize,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return {
      id: created.id,
      fileName: created.originalFilename,
      contentType: created.contentType,
      byteSize: Number(created.byteSize),
      url: `/secretariat/files/${created.id}`,
    }
  }

  async getFile(associationId: string, fileId: string) {
    const file = await AppDataSource.manager.findOne(FileEntity, {
      where: { id: fileId, associationId, deletedAt: IsNull() },
    })
    if (!file) {
      throw new AppError(404, 'FILE_NOT_FOUND', 'El archivo no existe en esta organización.')
    }
    const root = path.resolve(SECRETARIAT_UPLOAD_ROOT)
    const absolutePath = path.resolve(root, file.objectKey)
    if (absolutePath !== root && !absolutePath.startsWith(root + path.sep)) {
      throw new AppError(404, 'FILE_NOT_FOUND', 'El archivo no existe en esta organización.')
    }
    let buffer: Buffer
    try {
      buffer = await fs.readFile(absolutePath)
    } catch {
      throw new AppError(404, 'FILE_CONTENT_NOT_FOUND', 'No se encontró el contenido del archivo.')
    }
    return {
      buffer,
      contentType: file.contentType,
      fileName: file.originalFilename,
    }
  }

  // --------------------------------- Multas ---------------------------------

  private fineSelectSql() {
    return `
      SELECT f.id,
             f.meeting_id,
             meeting.title AS meeting_title,
             meeting.starts_at AS meeting_starts_at,
             meeting.meeting_type,
             f.member_id,
             member.member_code,
             person.given_names,
             person.family_names,
             f.amount::text AS amount,
             f.paid_amount::text AS paid_amount,
             f.status::text AS status,
             f.reason,
             f.waiver_reason,
             f.created_at,
             f.approved_at,
             f.payment_proof_file_id,
             proof_file.original_filename AS payment_proof_file_name,
             proof_file.content_type AS payment_proof_file_content_type,
             attendance.status AS attendance_status,
             attendance.justification_text,
             attendance.note AS attendance_note,
             attendance.justification_file_id,
             just_file.original_filename AS justification_file_name,
             just_file.content_type AS justification_file_content_type,
             last_payment.receipt_number,
             last_payment.received_on,
             last_payment.payment_method,
             last_payment.external_reference,
             last_payment.applied_amount::text AS last_payment_amount
        FROM governance.fines f
        INNER JOIN governance.meetings meeting ON meeting.id = f.meeting_id
        INNER JOIN core.members member ON member.id = f.member_id
        INNER JOIN core.persons person ON person.id = member.person_id
        LEFT JOIN governance.attendance_records attendance
          ON attendance.meeting_id = f.meeting_id
         AND attendance.member_id = f.member_id
        LEFT JOIN documents.files proof_file ON proof_file.id = f.payment_proof_file_id
        LEFT JOIN documents.files just_file ON just_file.id = attendance.justification_file_id
        LEFT JOIN LATERAL (
          SELECT receipt.receipt_number,
                 receipt.received_on,
                 receipt.payment_method,
                 receipt.external_reference,
                 allocation.applied_amount
            FROM finance.payment_allocations allocation
            INNER JOIN finance.payment_receipts receipt ON receipt.id = allocation.receipt_id
           WHERE allocation.fine_id = f.id
             AND receipt.status = 'confirmed'
           ORDER BY receipt.created_at DESC
           LIMIT 1
        ) last_payment ON TRUE
    `
  }

  private fineDto(row: FineRow) {
    const amount = normalizeMoney(row.amount)
    const paidAmount = normalizeMoney(row.paid_amount)
    return {
      id: row.id,
      meetingId: row.meeting_id,
      meetingTitle: row.meeting_title,
      meetingDate: row.meeting_starts_at ? meetingDateParts(row.meeting_starts_at).fecha : null,
      meetingStartsAt: isoDateTime(row.meeting_starts_at),
      meetingType: row.meeting_type,
      memberId: row.member_id,
      memberCode: row.member_code,
      memberName: fullName(row),
      concepto: row.reason,
      monto: amount,
      montoPagado: paidAmount,
      saldoPendiente: centsToMoney(Math.max(moneyToCents(amount) - moneyToCents(paidAmount), 0)),
      estado: fineEstado(row.status),
      estadoOriginal: row.status,
      fechaGeneracion: isoDateTime(row.created_at),
      fechaPago: dateOnly(row.received_on),
      metodoPago: row.payment_method,
      comprobante: row.external_reference,
      numeroRecibo: row.receipt_number,
      comprobanteArchivo: row.payment_proof_file_id
        ? {
            id: row.payment_proof_file_id,
            fileName: row.payment_proof_file_name ?? 'comprobante',
            contentType: row.payment_proof_file_content_type ?? 'application/octet-stream',
            url: `/secretariat/files/${row.payment_proof_file_id}`,
          }
        : null,
      motivoExoneracion:
        row.waiver_reason ??
        (row.status === GovernanceFineStatus.WAIVED
          ? row.justification_text ?? row.attendance_note
          : null),
      asistenciaEstado: row.attendance_status
        ? normalizeAttendanceStatus(row.attendance_status)
        : null,
      justificacionTexto: row.justification_text ?? null,
      archivoJustificacion: row.justification_file_id
        ? {
            id: row.justification_file_id,
            fileName: row.justification_file_name ?? 'justificativo',
            contentType: row.justification_file_content_type ?? 'application/octet-stream',
            url: `/secretariat/files/${row.justification_file_id}`,
          }
        : null,
    }
  }

  async listFines(associationId: string, query: SecretariatFinesQuery) {
    const params: unknown[] = [associationId]
    const clauses = ['meeting.association_id = $1']

    if (query.memberId) {
      params.push(query.memberId)
      clauses.push(`f.member_id = $${params.length}`)
    }
    if (query.meetingId) {
      params.push(query.meetingId)
      clauses.push(`f.meeting_id = $${params.length}`)
    }
    if (query.estado && query.estado !== 'TODAS') {
      if (query.estado === 'PENDIENTE') {
        clauses.push(`f.status IN ('proposed', 'pending_approval', 'approved')`)
      } else if (query.estado === 'PAGADA') {
        clauses.push(`f.status = 'paid'`)
      } else if (query.estado === 'EXONERADA') {
        clauses.push(`f.status IN ('waived', 'cancelled')`)
      }
    }
    const search = query.search?.trim()
    if (search) {
      params.push(`%${search.toLowerCase()}%`)
      clauses.push(
        `(LOWER(member.member_code) LIKE $${params.length} OR LOWER(person.given_names || ' ' || person.family_names) LIKE $${params.length} OR LOWER(meeting.title) LIKE $${params.length})`,
      )
    }

    const rows = await AppDataSource.manager.query<FineRow[]>(
      `${this.fineSelectSql()}
       WHERE ${clauses.join(' AND ')}
       ORDER BY f.created_at DESC, person.family_names ASC`,
      params,
    )
    return rows.map((row) => this.fineDto(row))
  }

  async getFine(associationId: string, fineId: string) {
    const rows = await AppDataSource.manager.query<FineRow[]>(
      `${this.fineSelectSql()}
       WHERE meeting.association_id = $1 AND f.id = $2`,
      [associationId, fineId],
    )
    const row = rows[0]
    if (!row) {
      throw new AppError(404, 'FINE_NOT_FOUND', 'La multa no existe en esta organización.')
    }
    return this.fineDto(row)
  }

  async payFine(
    associationId: string,
    fineId: string,
    input: PaySecretariatFineInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ) {
    if (!context.actorUserId) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }
    const before = await this.getFine(associationId, fineId)
    if (before.estado === 'PAGADA') {
      throw new AppError(409, 'FINE_ALREADY_PAID', 'La multa ya está pagada.')
    }
    if (before.estado === 'EXONERADA') {
      throw new AppError(409, 'FINE_ALREADY_EXONERATED', 'La multa ya fue exonerada y no puede pagarse.')
    }
    if (input.comprobanteFileId) {
      await this.assertFilesExist(AppDataSource.manager, associationId, [input.comprobanteFileId])
    }

    const amount =
      input.monto !== undefined && input.monto !== null
        ? normalizeMoney(input.monto)
        : before.saldoPendiente
    if (moneyToCents(amount) <= 0) {
      throw new AppError(422, 'FINE_PAYMENT_AMOUNT_INVALID', 'El monto a pagar debe ser mayor que cero.')
    }

    await governanceService.payFine(
      associationId,
      fineId,
      {
        amount,
        method: input.metodoPago,
        paidAt: input.fechaPago,
        externalReference: input.comprobante?.trim() || null,
        note: input.observacion?.trim() || undefined,
        idempotencyKey: idempotencyKey ?? undefined,
      },
      context,
      idempotencyKey,
    )

    if (input.comprobanteFileId) {
      await AppDataSource.query(
        `UPDATE governance.fines SET payment_proof_file_id = $1 WHERE id = $2`,
        [input.comprobanteFileId, fineId],
      )
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'governance.secretariat_fine_proof_attached',
        entitySchema: 'governance',
        entityTable: 'fines',
        entityId: fineId,
        after: { paymentProofFileId: input.comprobanteFileId },
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })
    }

    return this.getFine(associationId, fineId)
  }

  async exonerateFine(
    associationId: string,
    fineId: string,
    input: ExonerateSecretariatFineInput,
    context: AuditContext,
  ) {
    if (!context.actorUserId) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }
    const actorUserId = context.actorUserId
    const before = await this.getFine(associationId, fineId)
    if (before.estado === 'PAGADA') {
      throw new AppError(409, 'FINE_ALREADY_PAID', 'Una multa pagada no puede exonerarse.')
    }

    await AppDataSource.transaction(async (manager) => {
      const fine = await manager.findOne(Fine, {
        where: { id: fineId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!fine) {
        throw new AppError(404, 'FINE_NOT_FOUND', 'La multa no existe.')
      }
      const meeting = await manager.findOne(Meeting, {
        where: { id: fine.meetingId, associationId },
      })
      if (!meeting) {
        throw new AppError(404, 'FINE_NOT_FOUND', 'La multa no existe en esta organización.')
      }
      if (
        fine.status === GovernanceFineStatus.WAIVED ||
        fine.status === GovernanceFineStatus.CANCELLED
      ) {
        return
      }
      if (fine.status === GovernanceFineStatus.PAID) {
        throw new AppError(409, 'FINE_ALREADY_PAID', 'Una multa pagada no puede exonerarse.')
      }
      if (input.justificativoArchivoId) {
        await this.assertFilesExist(manager, associationId, [input.justificativoArchivoId])
      }

      await manager.query(
        `INSERT INTO governance.meeting_invitees (meeting_id, member_id, invited_at)
         VALUES ($1, $2, now())
         ON CONFLICT (meeting_id, member_id) DO NOTHING`,
        [meeting.id, fine.memberId],
      )

      const now = new Date()
      let justification = await manager.findOne(MeetingJustification, {
        where: { meetingId: meeting.id, memberId: fine.memberId },
        order: { submittedAt: 'DESC' },
        lock: { mode: 'pessimistic_write' },
      })
      if (!justification) {
        justification = manager.create(MeetingJustification, {
          meetingId: meeting.id,
          memberId: fine.memberId,
          explanation: input.motivo,
          fileId: input.justificativoArchivoId ?? null,
          status: 'approved',
          submittedAt: now,
          reviewedBy: actorUserId,
          reviewedAt: now,
          reviewNote: input.motivo,
        })
      } else {
        justification.explanation = input.motivo
        if (input.justificativoArchivoId) justification.fileId = input.justificativoArchivoId
        justification.status = 'approved'
        justification.reviewedBy = actorUserId
        justification.reviewedAt = now
        justification.reviewNote = input.motivo
      }
      justification = await manager.save(justification)

      let attendance = await manager.findOne(AttendanceRecord, {
        where: { meetingId: meeting.id, memberId: fine.memberId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!attendance) {
        attendance = manager.create(AttendanceRecord, {
          meetingId: meeting.id,
          memberId: fine.memberId,
          status: 'justified',
          note: `Justificación aceptada por Secretaría: ${input.motivo}`,
          substituteMemberId: null,
          justificationText: input.motivo,
          justificationFileId: input.justificativoArchivoId ?? null,
          fineId: null,
          recordedBy: actorUserId,
          recordedAt: now,
        })
      } else {
        attendance.status = 'justified'
        attendance.substituteMemberId = null
        attendance.justificationText = input.motivo
        if (input.justificativoArchivoId) {
          attendance.justificationFileId = input.justificativoArchivoId
        }
        attendance.note = `Justificación aceptada por Secretaría: ${input.motivo}`
        attendance.fineId = null
        attendance.recordedBy = actorUserId
        attendance.recordedAt = now
      }
      await manager.save(attendance)

      fine.status = GovernanceFineStatus.WAIVED
      fine.approvedBy = actorUserId
      fine.approvedAt = now
      fine.waiverReason = input.motivo
      fine.justificationId = justification.id
      await manager.save(fine)
    })

    const after = await this.getFine(associationId, fineId)

    await auditService.record({
      associationId,
      actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.secretariat_fine_exonerated',
      entitySchema: 'governance',
      entityTable: 'fines',
      entityId: fineId,
      before: { estado: before.estado, asistenciaEstado: before.asistenciaEstado },
      after: { estado: after.estado, asistenciaEstado: after.asistenciaEstado, motivo: input.motivo },
      reason: input.motivo,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }
}

export const secretariatService = new SecretariatService()
