import { In, IsNull, type EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  Activity,
  ActivityAssignee,
  AttendanceRecord,
  File,
  Fine,
  FinePolicy,
  Member,
  Meeting,
  MeetingAgreement,
  MeetingDocument,
  MeetingInvitee,
  MeetingJustification,
  MeetingMinute,
  MeetingRespons,
  PaymentAllocation,
  PaymentReceipt,
} from '../../entities'
import {
  FinancePaymentStatus,
  GovernanceFineStatus,
  GovernanceMeetingStatus,
} from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { hmacHex } from '../../utils/crypto'
import type { AuditContext } from '../audit/audit.context'
import { auditService } from '../audit/audit.service'
import { notificationsService } from '../notifications/notifications.dispatch'
import { findMemberIdForUser } from '../authorization/authorization.service'
import {
  centsToMoney,
  medioPagoFor,
  moneyToCents,
  todayIso,
} from '../finance/finance.constants'
import {
  assertPeriodOpen,
  beginIdempotency,
  cashBalance,
  completeIdempotency,
  createJournalEntry,
  getFundAccounts,
  getFundForUpdate,
  lockAssociation,
  nextEntryNumber,
  nextReceiptNumber,
} from '../finance/ledger.service'
import type {
  ActivityStatusChangeInput,
  AttendanceBulkInput,
  AttendanceRecordInput,
  CancelMeetingInput,
  CloseMeetingInput,
  CreateActivityInput,
  CreateJustificationInput,
  CreateMeetingInput,
  FineRulesInput,
  GenerateFinesInput,
  ListActivitiesQuery,
  ListFinesQuery,
  ListJustificationsQuery,
  ListMeetingsQuery,
  PayFineInput,
  RespondMeetingInput,
  ReviewJustificationInput,
  UpdateActivityInput,
  UpdateMeetingInput,
} from './governance.schema'

const ACTIVITY_TRANSITIONS: Record<string, string[]> = {
  pending: ['in_progress', 'completed', 'cancelled'],
  in_progress: ['pending', 'completed', 'cancelled'],
  completed: [],
  cancelled: [],
}

const MEETING_TRANSITIONS: Record<GovernanceMeetingStatus, GovernanceMeetingStatus[]> = {
  [GovernanceMeetingStatus.DRAFT]: [
    GovernanceMeetingStatus.PUBLISHED,
    GovernanceMeetingStatus.CANCELLED,
  ],
  [GovernanceMeetingStatus.PUBLISHED]: [
    GovernanceMeetingStatus.COMPLETED,
    GovernanceMeetingStatus.CANCELLED,
  ],
  [GovernanceMeetingStatus.COMPLETED]: [],
  [GovernanceMeetingStatus.CANCELLED]: [],
}

const ATTENDANCE_SET = new Set([
  'present',
  'present_substitute',
  'absent',
  'late',
  'justified',
  'unjustified_absent',
])

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : value
}

function dateOnly(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return value.slice(0, 10)
}

function dayBefore(value: string): string {
  const date = new Date(`${value}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

function addDays(value: Date, days: number): Date {
  return new Date(value.getTime() + days * 24 * 60 * 60 * 1000)
}

function fullName(member: Member): string {
  return `${member.person?.givenNames ?? ''} ${member.person?.familyNames ?? ''}`.trim()
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function uniqueUuids(values: string[]): string[] {
  return [...new Set(values)]
}

function meetingNotificationMessage(meeting: {
  title: string
  startsAt: string | null
  location: string | null
}): string {
  const when = meeting.startsAt
    ? new Intl.DateTimeFormat('es-EC', {
        dateStyle: 'full',
        timeStyle: 'short',
        timeZone: 'America/Guayaquil',
      }).format(new Date(meeting.startsAt))
    : 'fecha por confirmar'
  const place = meeting.location?.trim() || 'lugar por confirmar'

  return `Reunión "${meeting.title}" · ${when} · Lugar: ${place}. Revisa Mis reuniones para confirmar tu asistencia.`
}

function paginationMeta(page: number, limit: number, total: number) {
  return {
    page,
    limit,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
  }
}

type ActivityAssigneeDto = {
  memberId: string
  memberCode: string
  name: string
}

type ActivityDto = {
  id: string
  associationId: string
  meetingId: string | null
  title: string
  detail: string | null
  ownerMemberId: string | null
  owner: { memberId: string; memberCode: string; name: string } | null
  startsAt: string | null
  dueAt: string | null
  priority: string
  status: string
  createdBy: string
  createdAt: string | null
  assignees: ActivityAssigneeDto[]
}

type MeetingSummaryDto = {
  id: string
  associationId: string
  title: string
  meetingType: string
  startsAt: string | null
  endsAt: string | null
  mode: string
  location: string | null
  status: GovernanceMeetingStatus
  publishedAt: string | null
  createdAt: string | null
  updatedAt: string | null
  version: string | null
  organizer: { memberId: string; memberCode: string; name: string } | null
  inviteeCount: number
  attendanceCount: number
  responseCount: number
  myResponse?: string | null
  myAttendance?: string | null
  /** Necesarios para compartir la convocatoria completa por WhatsApp. */
  description: string | null
  agenda: unknown
  confirmationDeadline: string | null
}

type AttendanceDto = {
  id: string
  meetingId: string
  memberId: string
  memberCode: string | null
  memberName: string | null
  status: string
  note: string | null
  recordedBy: string
  recordedAt: string | null
}

type JustificationDto = {
  id: string
  meetingId: string
  meetingTitle: string | null
  memberId: string
  memberCode: string | null
  memberName: string | null
  explanation: string
  fileId: string | null
  status: string
  submittedAt: string | null
  reviewedBy: string | null
  reviewedAt: string | null
  reviewNote: string | null
}

type FineDto = {
  id: string
  finePolicyId: string
  finePolicyVersion: number | null
  meetingId: string
  meetingTitle: string | null
  meetingType: string | null
  meetingStartsAt: string | null
  memberId: string
  memberCode: string | null
  memberName: string | null
  justificationId: string | null
  amount: string
  paidAmount: string
  pendingAmount: string
  status: GovernanceFineStatus
  reason: string
  proposedBy: string
  approvedBy: string | null
  approvedAt: string | null
  createdAt: string | null
  payments?: Array<{
    receiptId: string
    receiptNumber: string
    amount: string
    method: string
    receivedOn: string | null
    status: string
  }>
}

type FineRulesDto = {
  id: string | null
  associationId: string
  version: number | null
  enabled: boolean
  fineAmount: string
  mandatoryMeetingTypes: string[]
  justificationDays: number
  requiresApproval: boolean
  effectiveFrom: string | null
  effectiveTo: string | null
  approvedBy: string | null
}

type MeetingDetailDto = MeetingSummaryDto & {
  description: string | null
  agenda: unknown
  confirmationDeadline: string | null
  invitees: Array<{
    memberId: string
    memberCode: string
    name: string
    invitedAt: string | null
    response: { response: string; note: string | null; respondedAt: string | null } | null
    attendance: { status: string; note: string | null; recordedAt: string | null } | null
    justification: JustificationDto | null
    fine: FineDto | null
  }>
  attendance: AttendanceDto[]
  justifications: JustificationDto[]
  fines: FineDto[]
  minutes: {
    id: string
    text: string
    fileId: string | null
    isPublicToInvitees: boolean
    approvedBy: string | null
    approvedAt: string | null
    publishedAt: string | null
  } | null
  agreements: Array<{
    id: string
    title: string
    detail: string | null
    responsibleMemberId: string | null
    responsibleMember: { memberId: string; memberCode: string; name: string } | null
    dueOn: string | null
    status: string
    createdAt: string | null
  }>
  documents: Array<{ id: string; fileId: string; visibleToInvitees: boolean }>
}

type FinePaymentAccounting = {
  receiptId: string
  receiptNumber: string
  journalEntryId: string
  journalEntryNumber: string
  amount: string
  cashBefore: string
  cashAfter: string
  fundCode: string
  ledgerBalanced: boolean
  debits: string
  credits: string
}

type FineRow = {
  id: string
  fine_policy_id: string
  policy_version: number | null
  meeting_id: string
  meeting_title: string | null
  meeting_type: string | null
  starts_at: Date | null
  member_id: string
  member_code: string | null
  given_names: string | null
  family_names: string | null
  justification_id: string | null
  amount: string
  paid_amount: string
  status: GovernanceFineStatus
  reason: string
  proposed_by: string
  approved_by: string | null
  approved_at: Date | null
  created_at: Date | null
}

function fineDtoFromRow(row: FineRow): FineDto {
  return {
    id: row.id,
    finePolicyId: row.fine_policy_id,
    finePolicyVersion: row.policy_version === null ? null : Number(row.policy_version),
    meetingId: row.meeting_id,
    meetingTitle: row.meeting_title,
    meetingType: row.meeting_type,
    meetingStartsAt: isoOrNull(row.starts_at),
    memberId: row.member_id,
    memberCode: row.member_code,
    memberName: `${row.given_names ?? ''} ${row.family_names ?? ''}`.trim() || null,
    justificationId: row.justification_id,
    amount: row.amount,
    paidAmount: row.paid_amount,
    pendingAmount: centsToMoney(
      Math.max(moneyToCents(row.amount) - moneyToCents(row.paid_amount), 0),
    ),
    status: row.status,
    reason: row.reason,
    proposedBy: row.proposed_by,
    approvedBy: row.approved_by,
    approvedAt: isoOrNull(row.approved_at),
    createdAt: isoOrNull(row.created_at),
  }
}

const FINE_SELECT = `
  f.id,
  f.fine_policy_id,
  policy.version AS policy_version,
  f.meeting_id,
  meeting.title AS meeting_title,
  meeting.meeting_type,
  meeting.starts_at,
  f.member_id,
  member.member_code,
  person.given_names,
  person.family_names,
  f.justification_id,
  f.amount::text AS amount,
  f.paid_amount::text AS paid_amount,
  f.status,
  f.reason,
  f.proposed_by,
  f.approved_by,
  f.approved_at,
  f.created_at
`

const FINE_FROM = `
  FROM governance.fines f
  INNER JOIN governance.meetings meeting ON meeting.id = f.meeting_id
  INNER JOIN core.members member ON member.id = f.member_id
  INNER JOIN core.persons person ON person.id = member.person_id
  LEFT JOIN governance.fine_policies policy ON policy.id = f.fine_policy_id
`

async function activityAssignees(
  manager: EntityManager,
  activityIds: string[],
): Promise<Map<string, ActivityAssigneeDto[]>> {
  const map = new Map<string, ActivityAssigneeDto[]>()

  if (activityIds.length === 0) return map

  const rows = await manager
    .createQueryBuilder(ActivityAssignee, 'assignee')
    .innerJoinAndSelect('assignee.member', 'member')
    .innerJoinAndSelect('member.person', 'person')
    .where('assignee.activityId IN (:...activityIds)', { activityIds })
    .orderBy('member.memberCode', 'ASC')
    .getMany()

  for (const row of rows) {
    const list = map.get(row.activityId) ?? []
    list.push({
      memberId: row.memberId,
      memberCode: row.member.memberCode,
      name: fullName(row.member),
    })
    map.set(row.activityId, list)
  }

  return map
}

function activityDto(
  activity: Activity,
  assignees: ActivityAssigneeDto[],
): ActivityDto {
  return {
    id: activity.id,
    associationId: activity.associationId,
    meetingId: activity.meetingId,
    title: activity.title,
    detail: activity.detail,
    ownerMemberId: activity.ownerMemberId,
    owner: activity.ownerMember
      ? {
          memberId: activity.ownerMember.id,
          memberCode: activity.ownerMember.memberCode,
          name: fullName(activity.ownerMember),
        }
      : null,
    startsAt: isoOrNull(activity.startsAt),
    dueAt: isoOrNull(activity.dueAt),
    priority: activity.priority,
    status: activity.status,
    createdBy: activity.createdBy,
    createdAt: isoOrNull(activity.createdAt),
    assignees,
  }
}

function meetingSummaryDto(
  meeting: Meeting,
  counts: { invitees: number; attendance: number; responses: number },
  my: { response?: string | null; attendance?: string | null } = {},
): MeetingSummaryDto {
  return {
    id: meeting.id,
    associationId: meeting.associationId,
    title: meeting.title,
    meetingType: meeting.meetingType,
    startsAt: isoOrNull(meeting.startsAt),
    endsAt: isoOrNull(meeting.endsAt),
    mode: meeting.mode,
    location: meeting.location,
    status: meeting.status,
    publishedAt: isoOrNull(meeting.publishedAt),
    createdAt: isoOrNull(meeting.createdAt),
    updatedAt: isoOrNull(meeting.updatedAt),
    version: isoOrNull(meeting.updatedAt),
    organizer: meeting.organizerMember
      ? {
          memberId: meeting.organizerMember.id,
          memberCode: meeting.organizerMember.memberCode,
          name: fullName(meeting.organizerMember),
        }
      : null,
    inviteeCount: counts.invitees,
    attendanceCount: counts.attendance,
    responseCount: counts.responses,
    ...(my.response !== undefined ? { myResponse: my.response } : {}),
    ...(my.attendance !== undefined ? { myAttendance: my.attendance } : {}),
    description: meeting.description,
    agenda: meeting.agenda,
    confirmationDeadline: isoOrNull(meeting.confirmationDeadline),
  }
}

function attendanceDto(
  record: AttendanceRecord,
  member?: Member | null,
): AttendanceDto {
  return {
    id: record.id,
    meetingId: record.meetingId,
    memberId: record.memberId,
    memberCode: member?.memberCode ?? null,
    memberName: member ? fullName(member) : null,
    status: record.status,
    note: record.note,
    recordedBy: record.recordedBy,
    recordedAt: isoOrNull(record.recordedAt),
  }
}

function justificationDto(
  justification: MeetingJustification,
  meeting?: Meeting | null,
  member?: Member | null,
): JustificationDto {
  return {
    id: justification.id,
    meetingId: justification.meetingId,
    meetingTitle: meeting?.title ?? null,
    memberId: justification.memberId,
    memberCode: member?.memberCode ?? null,
    memberName: member ? fullName(member) : null,
    explanation: justification.explanation,
    fileId: justification.fileId,
    status: justification.status,
    submittedAt: isoOrNull(justification.submittedAt),
    reviewedBy: justification.reviewedBy,
    reviewedAt: isoOrNull(justification.reviewedAt),
    reviewNote: justification.reviewNote,
  }
}

function fineRulesDto(policy: FinePolicy | null, associationId: string): FineRulesDto {
  if (!policy) {
    return {
      id: null,
      associationId,
      version: null,
      enabled: false,
      fineAmount: '0.00',
      mandatoryMeetingTypes: [],
      justificationDays: 0,
      requiresApproval: true,
      effectiveFrom: null,
      effectiveTo: null,
      approvedBy: null,
    }
  }

  return {
    id: policy.id,
    associationId: policy.associationId,
    version: policy.version,
    enabled: policy.enabled,
    fineAmount: policy.fineAmount,
    mandatoryMeetingTypes: stringArray(policy.mandatoryMeetingTypes),
    justificationDays: policy.justificationDays,
    requiresApproval: policy.requiresApproval,
    effectiveFrom: dateOnly(policy.effectiveFrom),
    effectiveTo: dateOnly(policy.effectiveTo),
    approvedBy: policy.approvedBy,
  }
}

async function activeFinePolicy(
  manager: EntityManager,
  associationId: string,
): Promise<FinePolicy | null> {
  const today = todayIso()
  return manager
    .createQueryBuilder(FinePolicy, 'policy')
    .where('policy.associationId = :associationId', { associationId })
    .andWhere('policy.effectiveFrom <= :today', { today })
    .andWhere('(policy.effectiveTo IS NULL OR policy.effectiveTo >= :today)', { today })
    .orderBy('policy.version', 'DESC')
    .getOne()
}

async function assertMembers(
  manager: EntityManager,
  associationId: string,
  memberIds: string[],
): Promise<Map<string, Member>> {
  const unique = uniqueUuids(memberIds)
  if (unique.length === 0) return new Map()

  const members = await manager.find(Member, {
    where: { id: In(unique), associationId },
    relations: { person: true },
  })

  if (members.length !== unique.length) {
    const found = new Set(members.map((member) => member.id))
    throw new AppError(
      422,
      'MEMBER_NOT_FOUND',
      'Uno o más socios no existen en esta organización.',
      [
        {
          field: 'memberIds',
          message: unique.filter((id) => !found.has(id)).join(', '),
        },
      ],
    )
  }

  return new Map(members.map((member) => [member.id, member]))
}

async function assertFiles(
  manager: EntityManager,
  associationId: string,
  fileIds: string[],
): Promise<void> {
  const unique = uniqueUuids(fileIds)
  if (unique.length === 0) return

  const files = await manager.find(File, {
    where: { id: In(unique), associationId, deletedAt: IsNull() },
  })

  if (files.length !== unique.length) {
    throw new AppError(
      422,
      'FILE_NOT_FOUND',
      'Uno o más documentos no existen en esta organización.',
      [{ field: 'documentIds', message: 'Verifica los identificadores de archivo.' }],
    )
  }
}

async function meetingCounts(
  manager: EntityManager,
  meetingIds: string[],
): Promise<Map<string, { invitees: number; attendance: number; responses: number }>> {
  const map = new Map<string, { invitees: number; attendance: number; responses: number }>()
  if (meetingIds.length === 0) return map

  const rows = await manager.query<
    Array<{
      meeting_id: string
      invitees: string
      attendance: string
      responses: string
    }>
  >(
    `SELECT meeting_id,
            COUNT(*)::text AS invitees,
            COUNT(*) FILTER (WHERE attendance_id IS NOT NULL)::text AS attendance,
            COUNT(*) FILTER (WHERE response_id IS NOT NULL)::text AS responses
       FROM (
         SELECT invitee.meeting_id,
                invitee.id AS invitee_id,
                attendance.id AS attendance_id,
                response.id AS response_id
           FROM governance.meeting_invitees invitee
           LEFT JOIN governance.attendance_records attendance
             ON attendance.meeting_id = invitee.meeting_id
            AND attendance.member_id = invitee.member_id
           LEFT JOIN governance.meeting_responses response
             ON response.meeting_id = invitee.meeting_id
            AND response.member_id = invitee.member_id
          WHERE invitee.meeting_id = ANY($1::uuid[])
       ) rows
      GROUP BY meeting_id`,
    [meetingIds],
  )

  for (const row of rows) {
    map.set(row.meeting_id, {
      invitees: Number(row.invitees),
      attendance: Number(row.attendance),
      responses: Number(row.responses),
    })
  }

  return map
}

async function getMeetingOrFail(
  manager: EntityManager,
  associationId: string,
  meetingId: string,
  lock = false,
): Promise<Meeting> {
  const meeting = await manager.findOne(Meeting, {
    where: { id: meetingId, associationId },
    relations: { organizerMember: { person: true } },
    ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
  })

  if (!meeting) {
    throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe en esta organización.')
  }

  return meeting
}

async function getFineRow(
  manager: EntityManager,
  associationId: string,
  fineId: string,
  lock = false,
): Promise<FineRow> {
  const rows = await manager.query<FineRow[]>(
    `SELECT ${FINE_SELECT}
       ${FINE_FROM}
      WHERE f.id = $1 AND meeting.association_id = $2
      ${lock ? 'FOR UPDATE OF f' : ''}`,
    [fineId, associationId],
  )

  const row = rows[0]
  if (!row) {
    throw new AppError(404, 'FINE_NOT_FOUND', 'La multa no existe en esta organización.')
  }

  return row
}

async function generateFinesForMeeting(
  manager: EntityManager,
  meeting: Meeting,
  policy: FinePolicy | null,
  context: AuditContext,
  options: { includeLate: boolean; reason?: string | null },
): Promise<{ generated: Fine[]; reason: string | null }> {
  if (!policy) {
    return { generated: [], reason: 'FINE_RULES_NOT_CONFIGURED' }
  }

  if (!policy.enabled) {
    return { generated: [], reason: 'FINES_DISABLED' }
  }

  if (!stringArray(policy.mandatoryMeetingTypes).includes(meeting.meetingType)) {
    return { generated: [], reason: 'MEETING_TYPE_NOT_MANDATORY' }
  }

  const attendance = await manager.find(AttendanceRecord, {
    where: { meetingId: meeting.id },
  })
  const targetStatuses = new Set(
    options.includeLate
      ? ['absent', 'late', 'unjustified_absent']
      : ['absent', 'unjustified_absent'],
  )
  const candidates = attendance.filter((record) => targetStatuses.has(record.status))

  if (candidates.length === 0) return { generated: [], reason: null }

  const approved = await manager.find(MeetingJustification, {
    where: { meetingId: meeting.id, status: 'approved' },
  })
  const approvedByMember = new Map(approved.map((item) => [item.memberId, item]))
  const existing = await manager.find(Fine, { where: { meetingId: meeting.id } })
  const existingMembers = new Set(existing.map((fine) => fine.memberId))
  const amount = policy.fineAmount
  const generated: Fine[] = []

  for (const record of candidates) {
    if (approvedByMember.has(record.memberId)) continue
    if (existingMembers.has(record.memberId)) continue

    const status = policy.requiresApproval
      ? GovernanceFineStatus.PENDING_APPROVAL
      : GovernanceFineStatus.APPROVED
    const fine = await manager.save(
      manager.create(Fine, {
        finePolicyId: policy.id,
        meetingId: meeting.id,
        memberId: record.memberId,
        justificationId: null,
        amount,
        paidAmount: '0.00',
        status,
        reason:
          options.reason?.trim() ||
          `Inasistencia a la reunión "${meeting.title}" (${meeting.meetingType}).`,
        proposedBy: context.actorUserId ?? meeting.createdBy,
        approvedBy: policy.requiresApproval ? null : context.actorUserId,
        approvedAt: policy.requiresApproval ? null : new Date(),
      }),
    )

    generated.push(fine)
  }

  return { generated, reason: null }
}

class GovernanceService {
  // ------------------------------ Actividades -----------------------------

  async listActivities(
    associationId: string,
    query: ListActivitiesQuery,
  ): Promise<{ data: ActivityDto[]; meta: ReturnType<typeof paginationMeta> }> {
    const manager = AppDataSource.manager
    const qb = manager
      .createQueryBuilder(Activity, 'activity')
      .leftJoinAndSelect('activity.ownerMember', 'owner')
      .leftJoinAndSelect('owner.person', 'ownerPerson')
      .leftJoinAndSelect('activity.meeting', 'meeting')
      .where('activity.associationId = :associationId', { associationId })

    if (query.status) qb.andWhere('activity.status = :status', { status: query.status })
    if (query.priority) qb.andWhere('activity.priority = :priority', { priority: query.priority })
    if (query.ownerMemberId) {
      qb.andWhere('activity.ownerMemberId = :ownerMemberId', {
        ownerMemberId: query.ownerMemberId,
      })
    }
    if (query.search) {
      qb.andWhere('(LOWER(activity.title) LIKE :search OR LOWER(COALESCE(activity.detail, \'\')) LIKE :search)', {
        search: `%${query.search.toLowerCase()}%`,
      })
    }

    const [rows, total] = await qb
      .orderBy('activity.createdAt', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount()

    const assignees = await activityAssignees(
      manager,
      rows.map((row) => row.id),
    )

    return {
      data: rows.map((row) => activityDto(row, assignees.get(row.id) ?? [])),
      meta: paginationMeta(query.page, query.limit, total),
    }
  }

  async getActivity(associationId: string, activityId: string): Promise<ActivityDto> {
    const manager = AppDataSource.manager
    const activity = await manager.findOne(Activity, {
      where: { id: activityId, associationId },
      relations: {
        ownerMember: { person: true },
        meeting: true,
      },
    })

    if (!activity) {
      throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'La actividad no existe en esta organización.')
    }

    const assignees = await activityAssignees(manager, [activity.id])
    return activityDto(activity, assignees.get(activity.id) ?? [])
  }

  async createActivity(
    associationId: string,
    input: CreateActivityInput,
    context: AuditContext,
  ): Promise<ActivityDto> {
    const activityId = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const ownerMemberId = input.ownerMemberId ?? input.owner ?? null
      if (ownerMemberId) await assertMembers(manager, associationId, [ownerMemberId])

      if (input.meetingId) {
        const meeting = await manager.findOne(Meeting, {
          where: { id: input.meetingId, associationId },
        })
        if (!meeting) {
          throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión indicada no existe.')
        }
      }

      const assigneeIds = uniqueUuids(input.assigneeIds ?? input.assignees ?? [])
      await assertMembers(manager, associationId, assigneeIds)

      const startsAt = input.startsAt ?? input.date ?? null
      const activity = await manager.save(
        manager.create(Activity, {
          associationId,
          meetingId: input.meetingId ?? null,
          title: input.title,
          detail: input.detail ?? input.description ?? null,
          ownerMemberId,
          startsAt: startsAt ? new Date(startsAt) : null,
          dueAt: input.dueAt ? new Date(input.dueAt) : null,
          priority: input.priority,
          status: input.status,
          createdBy: context.actorUserId ?? '',
        }),
      )

      for (const memberId of assigneeIds) {
        await manager.save(
          manager.create(ActivityAssignee, {
            activityId: activity.id,
            memberId,
          }),
        )
      }

      return activity.id
    })

    const created = await this.getActivity(associationId, activityId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.activity_created',
      entitySchema: 'governance',
      entityTable: 'activities',
      entityId: activityId,
      after: {
        title: created.title,
        status: created.status,
        priority: created.priority,
        ownerMemberId: created.ownerMemberId,
        meetingId: created.meetingId,
        assignees: created.assignees.map((item) => item.memberId),
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return created
  }

  async updateActivity(
    associationId: string,
    activityId: string,
    input: UpdateActivityInput,
    context: AuditContext,
  ): Promise<ActivityDto> {
    const before = await this.getActivity(associationId, activityId)

    await AppDataSource.transaction(async (manager) => {
      const activity = await manager.findOne(Activity, {
        where: { id: activityId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!activity) {
        throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'La actividad no existe.')
      }

      if (input.status && input.status !== activity.status) {
        const allowed = ACTIVITY_TRANSITIONS[activity.status] ?? []
        if (!allowed.includes(input.status)) {
          throw new AppError(
            409,
            'ACTIVITY_STATUS_TRANSITION_INVALID',
            `No se puede pasar de "${activity.status}" a "${input.status}".`,
            [{ field: 'status', message: `Transiciones permitidas: ${allowed.join(', ') || 'ninguna'}.` }],
          )
        }
      }

      const ownerMemberId =
        input.ownerMemberId !== undefined
          ? input.ownerMemberId
          : input.owner !== undefined
            ? input.owner
            : activity.ownerMemberId
      if (ownerMemberId) await assertMembers(manager, associationId, [ownerMemberId])

      if (input.meetingId) {
        const meeting = await manager.findOne(Meeting, {
          where: { id: input.meetingId, associationId },
        })
        if (!meeting) {
          throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión indicada no existe.')
        }
      }

      activity.title = input.title ?? activity.title
      if (input.detail !== undefined || input.description !== undefined) {
        activity.detail = input.detail ?? input.description ?? null
      }
      activity.ownerMemberId = ownerMemberId
      if (input.meetingId !== undefined) activity.meetingId = input.meetingId
      const startsAt = input.startsAt ?? input.date
      if (startsAt !== undefined) activity.startsAt = startsAt ? new Date(startsAt) : null
      if (input.dueAt !== undefined) activity.dueAt = input.dueAt ? new Date(input.dueAt) : null
      if (input.priority !== undefined) activity.priority = input.priority
      if (input.status !== undefined) activity.status = input.status
      await manager.save(activity)

      const assigneeIds =
        input.assigneeIds !== undefined || input.assignees !== undefined
          ? uniqueUuids(input.assigneeIds ?? input.assignees ?? [])
          : null

      if (assigneeIds) {
        await assertMembers(manager, associationId, assigneeIds)
        await manager.delete(ActivityAssignee, { activityId })
        for (const memberId of assigneeIds) {
          await manager.save(manager.create(ActivityAssignee, { activityId, memberId }))
        }
      }
    })

    const after = await this.getActivity(associationId, activityId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.activity_updated',
      entitySchema: 'governance',
      entityTable: 'activities',
      entityId: activityId,
      before: {
        title: before.title,
        status: before.status,
        priority: before.priority,
        ownerMemberId: before.ownerMemberId,
        startsAt: before.startsAt,
        dueAt: before.dueAt,
      },
      after: {
        title: after.title,
        status: after.status,
        priority: after.priority,
        ownerMemberId: after.ownerMemberId,
        startsAt: after.startsAt,
        dueAt: after.dueAt,
      },
      reason: input.note ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async setActivityStatus(
    associationId: string,
    activityId: string,
    input: ActivityStatusChangeInput,
    context: AuditContext,
  ): Promise<ActivityDto> {
    const before = await this.getActivity(associationId, activityId)
    const allowed = ACTIVITY_TRANSITIONS[before.status] ?? []

    if (before.status !== input.status && !allowed.includes(input.status)) {
      throw new AppError(
        409,
        'ACTIVITY_STATUS_TRANSITION_INVALID',
        `No se puede pasar de "${before.status}" a "${input.status}".`,
        [{ field: 'status', message: `Transiciones permitidas: ${allowed.join(', ') || 'ninguna'}.` }],
      )
    }

    await AppDataSource.transaction(async (manager) => {
      const activity = await manager.findOne(Activity, {
        where: { id: activityId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!activity) {
        throw new AppError(404, 'ACTIVITY_NOT_FOUND', 'La actividad no existe.')
      }

      activity.status = input.status
      await manager.save(activity)
    })

    const after = await this.getActivity(associationId, activityId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.activity_status_changed',
      entitySchema: 'governance',
      entityTable: 'activities',
      entityId: activityId,
      before: { status: before.status },
      after: { status: after.status },
      reason: input.note ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  // -------------------------------- Reuniones -----------------------------

  async listMeetings(
    associationId: string,
    query: ListMeetingsQuery,
  ): Promise<{ data: MeetingSummaryDto[]; meta: ReturnType<typeof paginationMeta> }> {
    const manager = AppDataSource.manager
    const qb = manager
      .createQueryBuilder(Meeting, 'meeting')
      .leftJoinAndSelect('meeting.organizerMember', 'organizer')
      .leftJoinAndSelect('organizer.person', 'organizerPerson')
      .where('meeting.associationId = :associationId', { associationId })

    if (query.status) qb.andWhere('meeting.status = :status', { status: query.status })
    if (query.type) qb.andWhere('meeting.meetingType = :type', { type: query.type })
    if (query.from) qb.andWhere('meeting.startsAt >= :from', { from: `${query.from}T00:00:00.000Z` })
    if (query.to) qb.andWhere('meeting.startsAt <= :to', { to: `${query.to}T23:59:59.999Z` })
    if (query.search) {
      qb.andWhere(
        '(LOWER(meeting.title) LIKE :search OR LOWER(COALESCE(meeting.location, \'\')) LIKE :search)',
        { search: `%${query.search.toLowerCase()}%` },
      )
    }

    const [rows, total] = await qb
      .orderBy('meeting.startsAt', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount()

    const counts = await meetingCounts(
      manager,
      rows.map((row) => row.id),
    )

    return {
      data: rows.map((row) =>
        meetingSummaryDto(
          row,
          counts.get(row.id) ?? { invitees: 0, attendance: 0, responses: 0 },
        ),
      ),
      meta: paginationMeta(query.page, query.limit, total),
    }
  }

  async listMyMeetings(
    associationId: string,
    memberId: string | null,
    query: ListMeetingsQuery,
  ): Promise<{ data: MeetingSummaryDto[]; meta: ReturnType<typeof paginationMeta> }> {
    if (!memberId) {
      return { data: [], meta: paginationMeta(query.page, query.limit, 0) }
    }

    const manager = AppDataSource.manager
    const qb = manager
      .createQueryBuilder(Meeting, 'meeting')
      .innerJoin(MeetingInvitee, 'invitee', 'invitee.meetingId = meeting.id')
      .leftJoinAndSelect('meeting.organizerMember', 'organizer')
      .leftJoinAndSelect('organizer.person', 'organizerPerson')
      .where('meeting.associationId = :associationId', { associationId })
      .andWhere('invitee.member_id = :memberId', { memberId })

    if (query.status) qb.andWhere('meeting.status = :status', { status: query.status })
    if (query.type) qb.andWhere('meeting.meetingType = :type', { type: query.type })

    const [rows, total] = await qb
      .orderBy('meeting.startsAt', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount()

    const ids = rows.map((row) => row.id)
    const counts = await meetingCounts(manager, ids)

    const responses =
      ids.length === 0
        ? []
        : await manager.find(MeetingRespons, {
            where: { meetingId: In(ids), memberId },
          })
    const attendance =
      ids.length === 0
        ? []
        : await manager.find(AttendanceRecord, {
            where: { meetingId: In(ids), memberId },
          })
    const responseByMeeting = new Map(responses.map((item) => [item.meetingId, item.response]))
    const attendanceByMeeting = new Map(attendance.map((item) => [item.meetingId, item.status]))

    return {
      data: rows.map((row) =>
        meetingSummaryDto(
          row,
          counts.get(row.id) ?? { invitees: 0, attendance: 0, responses: 0 },
          {
            response: responseByMeeting.get(row.id) ?? null,
            attendance: attendanceByMeeting.get(row.id) ?? null,
          },
        ),
      ),
      meta: paginationMeta(query.page, query.limit, total),
    }
  }

  async createMeeting(
    associationId: string,
    input: CreateMeetingInput,
    context: AuditContext,
  ): Promise<MeetingDetailDto> {
    const meetingId = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const startsAt = new Date(input.startsAt ?? input.date ?? '')
      if (Number.isNaN(startsAt.getTime())) {
        throw new AppError(422, 'MEETING_DATE_INVALID', 'La fecha de la reunión no es válida.')
      }
      const endsAt = input.endsAt ? new Date(input.endsAt) : null
      if (endsAt && endsAt.getTime() <= startsAt.getTime()) {
        throw new AppError(
          422,
          'MEETING_DATES_INVALID',
          'La fecha de finalización debe ser posterior al inicio.',
        )
      }
      const confirmationDeadline = input.confirmationDeadline
        ? new Date(input.confirmationDeadline)
        : null
      if (confirmationDeadline && confirmationDeadline.getTime() > startsAt.getTime()) {
        throw new AppError(
          422,
          'MEETING_CONFIRMATION_DEADLINE_INVALID',
          'El plazo de confirmación no puede ser posterior al inicio de la reunión.',
        )
      }

      const inviteeIds = uniqueUuids(input.inviteeIds ?? input.memberIds ?? [])
      await assertMembers(manager, associationId, inviteeIds)
      if (input.organizerMemberId) {
        await assertMembers(manager, associationId, [input.organizerMemberId])
      }
      await assertFiles(manager, associationId, input.documentIds)

      const meeting = await manager.save(
        manager.create(Meeting, {
          associationId,
          organizerMemberId: input.organizerMemberId ?? null,
          title: input.title,
          meetingType: input.meetingType ?? input.type ?? 'assembly',
          startsAt,
          endsAt,
          mode: input.mode,
          location: input.location ?? null,
          description: input.description ?? null,
          agenda: input.agenda,
          confirmationDeadline,
          status: GovernanceMeetingStatus.DRAFT,
          publishedAt: null,
          createdBy: context.actorUserId ?? '',
        }),
      )

      const now = new Date()
      for (const memberId of inviteeIds) {
        await manager.save(
          manager.create(MeetingInvitee, {
            meetingId: meeting.id,
            memberId,
            invitedAt: now,
          }),
        )
      }

      for (const fileId of uniqueUuids(input.documentIds)) {
        await manager.save(
          manager.create(MeetingDocument, {
            meetingId: meeting.id,
            fileId,
            visibleToInvitees: true,
          }),
        )
      }

      return meeting.id
    })

    const created = await this.getMeeting(associationId, meetingId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.meeting_created',
      entitySchema: 'governance',
      entityTable: 'meetings',
      entityId: meetingId,
      after: {
        title: created.title,
        meetingType: created.meetingType,
        startsAt: created.startsAt,
        status: created.status,
        invitees: created.invitees.length,
        documents: created.documents.length,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    // La notificación se crea al registrar la reunión (no solo al publicarla)
    // para todos los socios activos de la asociación, tal como se muestra en el
    // Portal de Socios PWA.
    const activeMembers = await AppDataSource.query<Array<{ id: string }>>(
      `SELECT id
         FROM core.members
        WHERE association_id = $1
          AND status = 'active'`,
      [associationId],
    )

    await notificationsService.createForMembers(
      activeMembers.map((member) => member.id),
      {
        kind: 'governance',
        title: `Nueva reunión: ${created.title}`,
        message: meetingNotificationMessage(created),
        relatedEntityType: 'meeting',
        relatedEntityId: meetingId,
      },
    )

    return created
  }

  async updateMeeting(
    associationId: string,
    meetingId: string,
    input: UpdateMeetingInput,
    context: AuditContext,
  ): Promise<MeetingDetailDto> {
    const before = await this.getMeeting(associationId, meetingId)

    await AppDataSource.transaction(async (manager) => {
      const meeting = await manager.findOne(Meeting, {
        where: { id: meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!meeting) {
        throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe.')
      }
      if (meeting.status !== GovernanceMeetingStatus.DRAFT) {
        throw new AppError(
          409,
          'MEETING_NOT_EDITABLE',
          'Solo una reunión en borrador puede editarse.',
        )
      }

      const version = input.version ?? input.expectedUpdatedAt
      if (version) {
        const expected = new Date(version)
        if (
          Number.isNaN(expected.getTime()) ||
          expected.getTime() !== meeting.updatedAt.getTime()
        ) {
          throw new AppError(
            409,
            'VERSION_CONFLICT',
            'La reunión fue modificada por otra operación. Vuelve a consultarla.',
            [{ field: 'version', message: 'La versión enviada no coincide con la actual.' }],
          )
        }
      }

      const startsAt = input.startsAt ?? input.date
      if (startsAt !== undefined) {
        const parsed = new Date(startsAt)
        if (Number.isNaN(parsed.getTime())) {
          throw new AppError(422, 'MEETING_DATE_INVALID', 'La fecha de la reunión no es válida.')
        }
        meeting.startsAt = parsed
      }
      if (input.endsAt !== undefined) {
        meeting.endsAt = input.endsAt ? new Date(input.endsAt) : null
      }
      if (meeting.endsAt && meeting.endsAt.getTime() <= meeting.startsAt.getTime()) {
        throw new AppError(
          422,
          'MEETING_DATES_INVALID',
          'La fecha de finalización debe ser posterior al inicio.',
        )
      }
      if (input.confirmationDeadline !== undefined) {
        meeting.confirmationDeadline = input.confirmationDeadline
          ? new Date(input.confirmationDeadline)
          : null
      }
      if (
        meeting.confirmationDeadline &&
        meeting.confirmationDeadline.getTime() > meeting.startsAt.getTime()
      ) {
        throw new AppError(
          422,
          'MEETING_CONFIRMATION_DEADLINE_INVALID',
          'El plazo de confirmación no puede ser posterior al inicio de la reunión.',
        )
      }

      meeting.title = input.title ?? meeting.title
      meeting.meetingType = input.meetingType ?? input.type ?? meeting.meetingType
      if (input.mode !== undefined) meeting.mode = input.mode
      if (input.location !== undefined) meeting.location = input.location
      if (input.description !== undefined) meeting.description = input.description
      if (input.agenda !== undefined) meeting.agenda = input.agenda
      if (input.organizerMemberId !== undefined) {
        if (input.organizerMemberId) {
          await assertMembers(manager, associationId, [input.organizerMemberId])
        }
        meeting.organizerMemberId = input.organizerMemberId
      }
      await manager.save(meeting)

      const inviteeIds =
        input.inviteeIds !== undefined || input.memberIds !== undefined
          ? uniqueUuids(input.inviteeIds ?? input.memberIds ?? [])
          : null
      if (inviteeIds) {
        await assertMembers(manager, associationId, inviteeIds)
        const [attendance, justifications, fines, responses] = await Promise.all([
          manager.count(AttendanceRecord, { where: { meetingId } }),
          manager.count(MeetingJustification, { where: { meetingId } }),
          manager.count(Fine, { where: { meetingId } }),
          manager.count(MeetingRespons, { where: { meetingId } }),
        ])
        if (attendance + justifications + fines + responses > 0) {
          throw new AppError(
            409,
            'MEETING_HAS_RECORDS',
            'No se pueden cambiar los invitados de una reunión con respuestas, asistencia, justificaciones o multas.',
          )
        }

        await manager.delete(MeetingInvitee, { meetingId })
        const now = new Date()
        for (const memberId of inviteeIds) {
          await manager.save(
            manager.create(MeetingInvitee, {
              meetingId,
              memberId,
              invitedAt: now,
            }),
          )
        }
      }

      if (input.documentIds !== undefined) {
        await assertFiles(manager, associationId, input.documentIds)
        await manager.delete(MeetingDocument, { meetingId })
        for (const fileId of uniqueUuids(input.documentIds)) {
          await manager.save(
            manager.create(MeetingDocument, {
              meetingId,
              fileId,
              visibleToInvitees: true,
            }),
          )
        }
      }
    })

    const after = await this.getMeeting(associationId, meetingId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.meeting_updated',
      entitySchema: 'governance',
      entityTable: 'meetings',
      entityId: meetingId,
      before: {
        title: before.title,
        startsAt: before.startsAt,
        status: before.status,
        invitees: before.invitees.length,
      },
      after: {
        title: after.title,
        startsAt: after.startsAt,
        status: after.status,
        invitees: after.invitees.length,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async publishMeeting(
    associationId: string,
    meetingId: string,
    context: AuditContext,
  ): Promise<MeetingDetailDto> {
    const meeting = await getMeetingOrFail(AppDataSource.manager, associationId, meetingId)
    if (meeting.status !== GovernanceMeetingStatus.DRAFT) {
      throw new AppError(
        409,
        'MEETING_NOT_PUBLISHABLE',
        'Solo una reunión en borrador puede publicarse.',
      )
    }

    await AppDataSource.transaction(async (manager) => {
      const locked = await manager.findOne(Meeting, {
        where: { id: meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!locked) throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe.')
      if (locked.status !== GovernanceMeetingStatus.DRAFT) {
        throw new AppError(409, 'MEETING_NOT_PUBLISHABLE', 'La reunión ya fue publicada.')
      }
      locked.status = GovernanceMeetingStatus.PUBLISHED
      locked.publishedAt = new Date()
      await manager.save(locked)
    })

    const after = await this.getMeeting(associationId, meetingId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.meeting_published',
      entitySchema: 'governance',
      entityTable: 'meetings',
      entityId: meetingId,
      before: { status: meeting.status },
      after: { status: after.status, publishedAt: after.publishedAt },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    await notificationsService.createForMembers(
      after.invitees.map((invitee) => invitee.memberId),
      {
        kind: 'governance',
        title: `Nueva reunión: ${after.title}`,
        message: meetingNotificationMessage(after),
        relatedEntityType: 'meeting',
        relatedEntityId: meetingId,
      },
    )

    return after
  }

  async cancelMeeting(
    associationId: string,
    meetingId: string,
    input: CancelMeetingInput,
    context: AuditContext,
  ): Promise<MeetingDetailDto> {
    const before = await this.getMeeting(associationId, meetingId)
    const allowed = MEETING_TRANSITIONS[before.status] ?? []
    if (!allowed.includes(GovernanceMeetingStatus.CANCELLED)) {
      throw new AppError(
        409,
        'MEETING_STATUS_TRANSITION_INVALID',
        `No se puede cancelar una reunión en estado "${before.status}".`,
      )
    }

    await AppDataSource.transaction(async (manager) => {
      const meeting = await manager.findOne(Meeting, {
        where: { id: meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!meeting) throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe.')
      meeting.status = GovernanceMeetingStatus.CANCELLED
      await manager.save(meeting)
    })

    const after = await this.getMeeting(associationId, meetingId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.meeting_cancelled',
      entitySchema: 'governance',
      entityTable: 'meetings',
      entityId: meetingId,
      before: { status: before.status },
      after: { status: after.status },
      reason: input.reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async closeMeeting(
    associationId: string,
    meetingId: string,
    input: CloseMeetingInput,
    context: AuditContext,
  ): Promise<{
    meeting: MeetingDetailDto
    generatedFines: number
    fineGenerationReason: string | null
  }> {
    const before = await this.getMeeting(associationId, meetingId)
    if (before.status !== GovernanceMeetingStatus.PUBLISHED) {
      throw new AppError(
        409,
        'MEETING_NOT_CLOSABLE',
        'Solo una reunión publicada puede cerrarse.',
      )
    }

    const result = await AppDataSource.transaction(async (manager) => {
      const meeting = await manager.findOne(Meeting, {
        where: { id: meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!meeting) throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe.')
      if (meeting.status !== GovernanceMeetingStatus.PUBLISHED) {
        throw new AppError(409, 'MEETING_NOT_CLOSABLE', 'La reunión ya fue cerrada o cancelada.')
      }

      for (const agreement of input.agreements) {
        if (agreement.responsibleMemberId) {
          await assertMembers(manager, associationId, [agreement.responsibleMemberId])
        }
      }

      meeting.status = GovernanceMeetingStatus.COMPLETED
      await manager.save(meeting)

      const minutes = await manager.findOne(MeetingMinute, { where: { meetingId } })
      if (minutes) {
        minutes.minutesText = input.minutes
        minutes.isPublicToInvitees = input.minutesPublic
        minutes.publishedAt = new Date()
        await manager.save(minutes)
      } else {
        await manager.save(
          manager.create(MeetingMinute, {
            meetingId,
            minutesText: input.minutes,
            fileId: null,
            isPublicToInvitees: input.minutesPublic,
            approvedBy: context.actorUserId,
            approvedAt: new Date(),
            publishedAt: new Date(),
          }),
        )
      }

      for (const agreement of input.agreements) {
        await manager.save(
          manager.create(MeetingAgreement, {
            meetingId,
            title: agreement.title,
            detail: agreement.detail ?? null,
            responsibleMemberId: agreement.responsibleMemberId ?? null,
            dueOn: agreement.dueOn ?? null,
            status: agreement.status,
          }),
        )
      }

      let generatedFines = 0
      let fineGenerationReason: string | null = null
      if (input.generateFines) {
        const policy = await activeFinePolicy(manager, associationId)
        const generation = await generateFinesForMeeting(manager, meeting, policy, context, {
          includeLate: false,
          reason: `Inasistencia a la reunión "${meeting.title}".`,
        })
        generatedFines = generation.generated.length
        fineGenerationReason = generation.reason
      }

      return { generatedFines, fineGenerationReason }
    })

    const after = await this.getMeeting(associationId, meetingId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.meeting_closed',
      entitySchema: 'governance',
      entityTable: 'meetings',
      entityId: meetingId,
      before: { status: before.status },
      after: {
        status: after.status,
        agreements: after.agreements.length,
        minutesPublished: Boolean(after.minutes),
        generatedFines: result.generatedFines,
        fineGenerationReason: result.fineGenerationReason,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return {
      meeting: after,
      generatedFines: result.generatedFines,
      fineGenerationReason: result.fineGenerationReason,
    }
  }

  async getMeeting(
    associationId: string,
    meetingId: string,
    scope?: { memberId: string | null; canSeeAll: boolean },
  ): Promise<MeetingDetailDto> {
    const manager = AppDataSource.manager
    const meeting = await getMeetingOrFail(manager, associationId, meetingId)
    const [invitees, responses, attendance, justifications, fineRows, minutes, agreements, documents] =
      await Promise.all([
        manager.find(MeetingInvitee, {
          where: { meetingId },
          relations: { member: { person: true } },
          order: { invitedAt: 'ASC' },
        }),
        manager.find(MeetingRespons, { where: { meetingId } }),
        manager.find(AttendanceRecord, { where: { meetingId } }),
        manager.find(MeetingJustification, {
          where: { meetingId },
          order: { submittedAt: 'DESC' },
        }),
        manager.query<FineRow[]>(
          `SELECT ${FINE_SELECT}
             ${FINE_FROM}
            WHERE f.meeting_id = $1 AND meeting.association_id = $2
            ORDER BY f.created_at ASC`,
          [meetingId, associationId],
        ),
        manager.findOne(MeetingMinute, { where: { meetingId } }),
        manager.find(MeetingAgreement, {
          where: { meetingId },
          relations: { responsibleMember: { person: true } },
          order: { createdAt: 'ASC' },
        }),
        manager.find(MeetingDocument, { where: { meetingId } }),
      ])

    const fines = fineRows.map(fineDtoFromRow)
    const responseByMember = new Map(responses.map((item) => [item.memberId, item]))
    const attendanceByMember = new Map(attendance.map((item) => [item.memberId, item]))
    const justificationByMember = new Map<string, MeetingJustification>()
    for (const item of justifications) {
      if (!justificationByMember.has(item.memberId)) {
        justificationByMember.set(item.memberId, item)
      }
    }
    const fineByMember = new Map(fines.map((item) => [item.memberId, item]))

    const scopedMemberId = scope && !scope.canSeeAll ? scope.memberId : null
    if (scope && !scope.canSeeAll && !scopedMemberId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'El usuario no tiene un socio vinculado para consultar la reunión.',
      )
    }

    const inviteesView = scopedMemberId
      ? invitees.filter((invitee) => invitee.memberId === scopedMemberId)
      : invitees
    const attendanceView = scopedMemberId
      ? attendance.filter((record) => record.memberId === scopedMemberId)
      : attendance
    const justificationsView = scopedMemberId
      ? justifications.filter((item) => item.memberId === scopedMemberId)
      : justifications
    const finesView = scopedMemberId
      ? fines.filter((fine) => fine.memberId === scopedMemberId)
      : fines
    const documentsView = scopedMemberId
      ? documents.filter((document) => document.visibleToInvitees)
      : documents
    const minutesView =
      minutes && (!scopedMemberId || minutes.isPublicToInvitees) ? minutes : null

    return {
      ...meetingSummaryDto(meeting, {
        invitees: invitees.length,
        attendance: attendance.length,
        responses: responses.length,
      }),
      description: meeting.description,
      agenda: meeting.agenda,
      confirmationDeadline: isoOrNull(meeting.confirmationDeadline),
      invitees: inviteesView.map((invitee) => {
        const response = responseByMember.get(invitee.memberId)
        const attendanceRecord = attendanceByMember.get(invitee.memberId)
        const justification = justificationByMember.get(invitee.memberId)

        return {
          memberId: invitee.memberId,
          memberCode: invitee.member.memberCode,
          name: fullName(invitee.member),
          invitedAt: isoOrNull(invitee.invitedAt),
          response: response
            ? {
                response: response.response,
                note: response.note,
                respondedAt: isoOrNull(response.respondedAt),
              }
            : null,
          attendance: attendanceRecord
            ? {
                status: attendanceRecord.status,
                note: attendanceRecord.note,
                recordedAt: isoOrNull(attendanceRecord.recordedAt),
              }
            : null,
          justification: justification
            ? justificationDto(justification, meeting, invitee.member)
            : null,
          fine: fineByMember.get(invitee.memberId) ?? null,
        }
      }),
      attendance: attendanceView.map((record) =>
        attendanceDto(record, invitees.find((item) => item.memberId === record.memberId)?.member),
      ),
      justifications: justificationsView.map((item) =>
        justificationDto(
          item,
          meeting,
          invitees.find((invitee) => invitee.memberId === item.memberId)?.member,
        ),
      ),
      fines: finesView,
      minutes: minutesView
        ? {
            id: minutesView.id,
            text: minutesView.minutesText,
            fileId: minutesView.fileId,
            isPublicToInvitees: minutesView.isPublicToInvitees,
            approvedBy: minutesView.approvedBy,
            approvedAt: isoOrNull(minutesView.approvedAt),
            publishedAt: isoOrNull(minutesView.publishedAt),
          }
        : null,
      agreements: agreements.map((agreement) => ({
        id: agreement.id,
        title: agreement.title,
        detail: agreement.detail,
        responsibleMemberId: agreement.responsibleMemberId,
        responsibleMember: agreement.responsibleMember
          ? {
              memberId: agreement.responsibleMember.id,
              memberCode: agreement.responsibleMember.memberCode,
              name: fullName(agreement.responsibleMember),
            }
          : null,
        dueOn: dateOnly(agreement.dueOn),
        status: agreement.status,
        createdAt: isoOrNull(agreement.createdAt),
      })),
      documents: documentsView.map((document) => ({
        id: document.id,
        fileId: document.fileId,
        visibleToInvitees: document.visibleToInvitees,
      })),
    }
  }

  async isMeetingInvitee(
    associationId: string,
    meetingId: string,
    userId: string,
  ): Promise<string | null> {
    const memberId = await findMemberIdForUser(userId, associationId)
    if (!memberId) return null

    const meeting = await AppDataSource.getRepository(Meeting).findOne({
      where: { id: meetingId, associationId },
      select: { id: true },
    })
    if (!meeting) return null

    const invitee = await AppDataSource.getRepository(MeetingInvitee).findOne({
      where: { meetingId, memberId },
      select: { id: true },
    })

    return invitee ? memberId : null
  }

  async respondMeeting(
    associationId: string,
    meetingId: string,
    memberId: string,
    input: RespondMeetingInput,
    context: AuditContext,
  ): Promise<{
    response: {
      id: string
      meetingId: string
      memberId: string
      response: string
      note: string | null
      respondedAt: string | null
    }
    justification: JustificationDto | null
  }> {
    const normalized = input.response === 'cannot_attend' ? 'cannot-attend' : input.response

    const result = await AppDataSource.transaction(async (manager) => {
      const meeting = await manager.findOne(Meeting, {
        where: { id: meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!meeting) {
        throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe en esta organización.')
      }
      if (meeting.status !== GovernanceMeetingStatus.PUBLISHED) {
        throw new AppError(
          409,
          'MEETING_NOT_OPEN_FOR_RESPONSES',
          'Solo las reuniones publicadas aceptan respuestas.',
        )
      }
      if (
        meeting.confirmationDeadline &&
        Date.now() > meeting.confirmationDeadline.getTime()
      ) {
        throw new AppError(
          409,
          'MEETING_CONFIRMATION_CLOSED',
          'El plazo para confirmar asistencia ya venció.',
        )
      }

      const invitee = await manager.findOne(MeetingInvitee, {
        where: { meetingId, memberId },
        relations: { member: { person: true } },
      })
      if (!invitee) {
        throw new AppError(403, 'FORBIDDEN', 'Solo los socios invitados pueden responder esta reunión.')
      }

      let response = await manager.findOne(MeetingRespons, {
        where: { meetingId, memberId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!response) {
        response = manager.create(MeetingRespons, {
          meetingId,
          memberId,
          response: normalized,
          note: input.note ?? null,
          respondedAt: new Date(),
        })
      } else {
        response.response = normalized
        response.note = input.note ?? null
        response.respondedAt = new Date()
      }
      response = await manager.save(response)

      let justification: MeetingJustification | null = null
      if (normalized === 'cannot-attend' && input.justification?.trim()) {
        const existing = await manager.find(MeetingJustification, {
          where: { meetingId, memberId },
          order: { submittedAt: 'DESC' },
        })
        const approved = existing.find((item) => item.status === 'approved')
        if (approved) {
          justification = approved
        } else if (!existing.some((item) => item.status === 'pending')) {
          justification = await manager.save(
            manager.create(MeetingJustification, {
              meetingId,
              memberId,
              explanation: input.justification.trim(),
              fileId: null,
              status: 'pending',
              submittedAt: new Date(),
              reviewedBy: null,
              reviewedAt: null,
              reviewNote: null,
            }),
          )
        } else {
          justification = existing.find((item) => item.status === 'pending') ?? null
        }
      }

      return { response, justification, member: invitee.member }
    })

    const responseDto = {
      id: result.response.id,
      meetingId: result.response.meetingId,
      memberId: result.response.memberId,
      response: result.response.response,
      note: result.response.note,
      respondedAt: isoOrNull(result.response.respondedAt),
    }

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.meeting_response_recorded',
      entitySchema: 'governance',
      entityTable: 'meeting_responses',
      entityId: result.response.id,
      after: {
        meetingId,
        memberId,
        response: result.response.response,
        note: result.response.note,
        justificationId: result.justification?.id ?? null,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    if (result.justification) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'governance.justification_submitted',
        entitySchema: 'governance',
        entityTable: 'meeting_justifications',
        entityId: result.justification.id,
        after: {
          meetingId,
          memberId,
          status: result.justification.status,
          explanation: result.justification.explanation,
        },
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })
    }

    return {
      response: responseDto,
      justification: result.justification
        ? justificationDto(result.justification, null, result.member)
        : null,
    }
  }

  // -------------------------------- Asistencia ----------------------------

  async listAttendance(
    associationId: string,
    meetingId: string,
  ): Promise<AttendanceDto[]> {
    const manager = AppDataSource.manager
    const meeting = await getMeetingOrFail(manager, associationId, meetingId)
    const records = await manager.find(AttendanceRecord, {
      where: { meetingId: meeting.id },
    })
    const invitees = await manager.find(MeetingInvitee, {
      where: { meetingId: meeting.id },
      relations: { member: { person: true } },
    })
    const memberByMemberId = new Map(invitees.map((invitee) => [invitee.memberId, invitee.member]))

    return records
      .map((record) => attendanceDto(record, memberByMemberId.get(record.memberId)))
      .sort((a, b) => (a.memberCode ?? '').localeCompare(b.memberCode ?? ''))
  }

  async recordAttendance(
    associationId: string,
    meetingId: string,
    input: AttendanceBulkInput,
    context: AuditContext,
  ): Promise<AttendanceDto[]> {
    await AppDataSource.transaction(async (manager) => {
      const meeting = await manager.findOne(Meeting, {
        where: { id: meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!meeting) {
        throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe en esta organización.')
      }
      if (
        meeting.status !== GovernanceMeetingStatus.PUBLISHED &&
        meeting.status !== GovernanceMeetingStatus.COMPLETED
      ) {
        throw new AppError(
          409,
          'MEETING_NOT_OPEN_FOR_ATTENDANCE',
          'Solo una reunión publicada o cerrada permite registrar asistencia.',
        )
      }

      const recordMemberIds = uniqueUuids(input.records.map((record) => record.memberId))
      const invitees = await manager.find(MeetingInvitee, {
        where: { meetingId, memberId: In(recordMemberIds) },
      })
      const invited = new Set(invitees.map((invitee) => invitee.memberId))
      const missing = recordMemberIds.filter((memberId) => !invited.has(memberId))
      if (missing.length > 0) {
        throw new AppError(
          422,
          'ATTENDANCE_MEMBER_NOT_INVITED',
          'Solo los socios invitados pueden tener registro de asistencia.',
          [{ field: 'records', message: missing.join(', ') }],
        )
      }

      const justifiedMemberIds = input.records
        .filter((record) => record.status === 'justified')
        .map((record) => record.memberId)
      if (justifiedMemberIds.length > 0) {
        const approved = await manager.find(MeetingJustification, {
          where: {
            meetingId,
            memberId: In(justifiedMemberIds),
            status: 'approved',
          },
        })
        const approvedMembers = new Set(approved.map((item) => item.memberId))
        const lacking = justifiedMemberIds.filter((memberId) => !approvedMembers.has(memberId))
        if (lacking.length > 0) {
          throw new AppError(
            422,
            'JUSTIFICATION_NOT_APPROVED',
            'La asistencia justificada requiere una justificación aprobada.',
            [{ field: 'records', message: lacking.join(', ') }],
          )
        }
      }

      for (const record of input.records) {
        if (!ATTENDANCE_SET.has(record.status)) {
          throw new AppError(422, 'ATTENDANCE_STATUS_INVALID', 'El estado de asistencia no es válido.')
        }

        let existing = await manager.findOne(AttendanceRecord, {
          where: { meetingId, memberId: record.memberId },
          lock: { mode: 'pessimistic_write' },
        })
        if (!existing) {
          existing = manager.create(AttendanceRecord, {
            meetingId,
            memberId: record.memberId,
            status: record.status,
            note: record.note ?? null,
            recordedBy: context.actorUserId ?? '',
            recordedAt: new Date(),
          })
        } else {
          existing.status = record.status
          existing.note = record.note ?? null
          existing.recordedBy = context.actorUserId ?? existing.recordedBy
          existing.recordedAt = new Date()
        }
        await manager.save(existing)
      }
    })

    const after = await this.listAttendance(associationId, meetingId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.attendance_recorded',
      entitySchema: 'governance',
      entityTable: 'attendance_records',
      entityId: meetingId,
      after: {
        meetingId,
        records: input.records.map((record) => ({
          memberId: record.memberId,
          status: record.status,
        })),
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async recordSingleAttendance(
    associationId: string,
    meetingId: string,
    input: AttendanceRecordInput,
    context: AuditContext,
  ): Promise<AttendanceDto[]> {
    return this.recordAttendance(
      associationId,
      meetingId,
      { records: [input] },
      context,
    )
  }

  // ------------------------------ Justificaciones -------------------------

  async listJustifications(
    associationId: string,
    query: ListJustificationsQuery,
    scope: { memberId: string | null; canSeeAll: boolean },
  ): Promise<{ data: JustificationDto[]; meta: ReturnType<typeof paginationMeta> }> {
    const manager = AppDataSource.manager

    // Sin relación declarada en la entidad: el alcance se resuelve con SQL.
    const params: unknown[] = [associationId]
    const clauses = ['meeting.association_id = $1']

    if (!scope.canSeeAll) {
      if (!scope.memberId) {
        return { data: [], meta: paginationMeta(query.page, query.limit, 0) }
      }
      params.push(scope.memberId)
      clauses.push(`justification.member_id = $${params.length}`)
    } else if (query.memberId) {
      params.push(query.memberId)
      clauses.push(`justification.member_id = $${params.length}`)
    }

    if (query.meetingId) {
      params.push(query.meetingId)
      clauses.push(`justification.meeting_id = $${params.length}`)
    }
    if (query.status) {
      params.push(query.status)
      clauses.push(`justification.status = $${params.length}`)
    }

    const countRows = await manager.query<Array<{ total: string }>>(
      `SELECT COUNT(*)::text AS total
         FROM governance.meeting_justifications justification
         INNER JOIN governance.meetings meeting ON meeting.id = justification.meeting_id
        WHERE ${clauses.join(' AND ')}`,
      params,
    )

    const dataParams = [...params, query.limit, (query.page - 1) * query.limit]
    const rows = await manager.query<
      Array<{
        id: string
        meeting_id: string
        meeting_title: string
        member_id: string
        member_code: string
        given_names: string
        family_names: string
        explanation: string
        file_id: string | null
        status: string
        submitted_at: Date
        reviewed_by: string | null
        reviewed_at: Date | null
        review_note: string | null
      }>
    >(
      `SELECT justification.id,
              justification.meeting_id,
              meeting.title AS meeting_title,
              justification.member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              justification.explanation,
              justification.file_id,
              justification.status,
              justification.submitted_at,
              justification.reviewed_by,
              justification.reviewed_at,
              justification.review_note
         FROM governance.meeting_justifications justification
         INNER JOIN governance.meetings meeting ON meeting.id = justification.meeting_id
         INNER JOIN core.members member ON member.id = justification.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE ${clauses.join(' AND ')}
        ORDER BY justification.submitted_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      dataParams,
    )

    const total = Number(countRows[0]?.total ?? 0)

    return {
      data: rows.map((row) => ({
        id: row.id,
        meetingId: row.meeting_id,
        meetingTitle: row.meeting_title,
        memberId: row.member_id,
        memberCode: row.member_code,
        memberName: `${row.given_names} ${row.family_names}`.trim(),
        explanation: row.explanation,
        fileId: row.file_id,
        status: row.status,
        submittedAt: isoOrNull(row.submitted_at),
        reviewedBy: row.reviewed_by,
        reviewedAt: isoOrNull(row.reviewed_at),
        reviewNote: row.review_note,
      })),
      meta: paginationMeta(query.page, query.limit, total),
    }
  }

  async getJustification(
    associationId: string,
    justificationId: string,
  ): Promise<JustificationDto> {
    const manager = AppDataSource.manager
    const justification = await manager.findOne(MeetingJustification, {
      where: { id: justificationId },
    })
    if (!justification) {
      throw new AppError(404, 'JUSTIFICATION_NOT_FOUND', 'La justificación no existe.')
    }

    const meeting = await manager.findOne(Meeting, {
      where: { id: justification.meetingId, associationId },
    })
    if (!meeting) {
      throw new AppError(404, 'JUSTIFICATION_NOT_FOUND', 'La justificación no existe en esta organización.')
    }

    const member = await manager.findOne(Member, {
      where: { id: justification.memberId, associationId },
      relations: { person: true },
    })

    return justificationDto(justification, meeting, member)
  }

  async justificationOwner(
    associationId: string,
    justificationId: string,
  ): Promise<string | null> {
    const rows = await AppDataSource.query<Array<{ member_id: string }>>(
      `SELECT justification.member_id
         FROM governance.meeting_justifications justification
         INNER JOIN governance.meetings meeting ON meeting.id = justification.meeting_id
        WHERE justification.id = $1 AND meeting.association_id = $2`,
      [justificationId, associationId],
    )

    return rows[0]?.member_id ?? null
  }

  async createJustification(
    associationId: string,
    input: CreateJustificationInput,
    memberId: string,
    context: AuditContext,
  ): Promise<JustificationDto> {
    const justificationId = await AppDataSource.transaction(async (manager) => {
      const meeting = await manager.findOne(Meeting, {
        where: { id: input.meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!meeting) {
        throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe en esta organización.')
      }
      if (meeting.status === GovernanceMeetingStatus.CANCELLED) {
        throw new AppError(
          409,
          'MEETING_CANCELLED',
          'No se puede justificar una reunión cancelada.',
        )
      }

      const invitee = await manager.findOne(MeetingInvitee, {
        where: { meetingId: meeting.id, memberId },
      })
      if (!invitee) {
        throw new AppError(403, 'FORBIDDEN', 'Solo los socios invitados pueden justificar su inasistencia.')
      }

      const member = await manager.findOne(Member, {
        where: { id: memberId, associationId },
      })
      if (!member) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      const policy = await activeFinePolicy(manager, associationId)
      const days = policy?.justificationDays ?? 0
      const deadline = addDays(meeting.startsAt, days)
      if (Date.now() > deadline.getTime()) {
        throw new AppError(
          422,
          'JUSTIFICATION_WINDOW_CLOSED',
          'El plazo para presentar la justificación venció.',
          [
            {
              field: 'meetingId',
              message: `Plazo: ${days} día(s) desde ${meeting.startsAt.toISOString()}.`,
            },
          ],
        )
      }

      const existing = await manager.find(MeetingJustification, {
        where: { meetingId: meeting.id, memberId },
        order: { submittedAt: 'DESC' },
      })
      if (existing.some((item) => item.status === 'approved')) {
        throw new AppError(
          409,
          'JUSTIFICATION_ALREADY_APPROVED',
          'La inasistencia ya tiene una justificación aprobada.',
        )
      }
      if (existing.some((item) => item.status === 'pending')) {
        throw new AppError(
          409,
          'JUSTIFICATION_ALREADY_PENDING',
          'Ya existe una justificación pendiente de revisión para esta reunión.',
        )
      }

      if (input.fileId) {
        await assertFiles(manager, associationId, [input.fileId])
      }

      const justification = await manager.save(
        manager.create(MeetingJustification, {
          meetingId: meeting.id,
          memberId,
          explanation: input.explanation,
          fileId: input.fileId ?? null,
          status: 'pending',
          submittedAt: new Date(),
          reviewedBy: null,
          reviewedAt: null,
          reviewNote: null,
        }),
      )

      return justification.id
    })

    const created = await this.getJustification(associationId, justificationId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.justification_submitted',
      entitySchema: 'governance',
      entityTable: 'meeting_justifications',
      entityId: justificationId,
      after: {
        meetingId: created.meetingId,
        memberId: created.memberId,
        status: created.status,
        explanation: created.explanation,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return created
  }

  async reviewJustification(
    associationId: string,
    justificationId: string,
    input: ReviewJustificationInput,
    context: AuditContext,
  ): Promise<{
    justification: JustificationDto
    attendance: AttendanceDto | null
    waivedFineId: string | null
  }> {
    const before = await this.getJustification(associationId, justificationId)

    const result = await AppDataSource.transaction(async (manager) => {
      const justification = await manager.findOne(MeetingJustification, {
        where: { id: justificationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!justification) {
        throw new AppError(404, 'JUSTIFICATION_NOT_FOUND', 'La justificación no existe.')
      }
      if (justification.status !== 'pending') {
        throw new AppError(
          409,
          'JUSTIFICATION_ALREADY_REVIEWED',
          'La justificación ya fue revisada.',
        )
      }

      const meeting = await manager.findOne(Meeting, {
        where: { id: justification.meetingId, associationId },
      })
      if (!meeting) {
        throw new AppError(404, 'JUSTIFICATION_NOT_FOUND', 'La justificación no existe en esta organización.')
      }

      const approved = input.decision === 'approve'
      justification.status = approved ? 'approved' : 'rejected'
      justification.reviewedBy = context.actorUserId
      justification.reviewedAt = new Date()
      justification.reviewNote = input.note
      await manager.save(justification)

      let attendance = await manager.findOne(AttendanceRecord, {
        where: { meetingId: justification.meetingId, memberId: justification.memberId },
        lock: { mode: 'pessimistic_write' },
      })

      if (approved) {
        if (!attendance) {
          attendance = manager.create(AttendanceRecord, {
            meetingId: justification.meetingId,
            memberId: justification.memberId,
            status: 'justified',
            note: `Justificación aprobada: ${input.note}`,
            recordedBy: context.actorUserId ?? '',
            recordedAt: new Date(),
          })
        } else {
          attendance.status = 'justified'
          attendance.note = `Justificación aprobada: ${input.note}`
          attendance.recordedBy = context.actorUserId ?? attendance.recordedBy
          attendance.recordedAt = new Date()
        }
        attendance = await manager.save(attendance)
      } else if (attendance?.status === 'justified') {
        attendance.status = 'absent'
        attendance.note = `Justificación rechazada: ${input.note}`
        attendance.recordedBy = context.actorUserId ?? attendance.recordedBy
        attendance.recordedAt = new Date()
        attendance = await manager.save(attendance)
      }

      let waivedFineId: string | null = null
      if (approved) {
        const fine = await manager.findOne(Fine, {
          where: { meetingId: justification.meetingId, memberId: justification.memberId },
          lock: { mode: 'pessimistic_write' },
        })
        if (
          fine &&
          (fine.status === GovernanceFineStatus.PROPOSED ||
            fine.status === GovernanceFineStatus.PENDING_APPROVAL ||
            fine.status === GovernanceFineStatus.APPROVED)
        ) {
          fine.status = GovernanceFineStatus.WAIVED
          fine.justificationId = justification.id
          fine.approvedBy = context.actorUserId
          fine.approvedAt = new Date()
          await manager.save(fine)
          waivedFineId = fine.id
        }
      }

      return {
        justification,
        attendance,
        waivedFineId,
        member: await manager.findOne(Member, {
          where: { id: justification.memberId, associationId },
          relations: { person: true },
        }),
        meeting,
      }
    })

    const justification = await this.getJustification(associationId, justificationId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType:
        input.decision === 'approve'
          ? 'governance.justification_approved'
          : 'governance.justification_rejected',
      entitySchema: 'governance',
      entityTable: 'meeting_justifications',
      entityId: justificationId,
      before: { status: before.status },
      after: {
        status: justification.status,
        attendanceStatus: result.attendance?.status ?? null,
        waivedFineId: result.waivedFineId,
      },
      reason: input.note,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    await notificationsService.createForMember({
      memberId: justification.memberId,
      kind: 'governance',
      title:
        input.decision === 'approve'
          ? 'Justificación aprobada'
          : 'Justificación rechazada',
      message: `${justification.meetingTitle ?? 'Reunión'}: ${input.note}`,
      relatedEntityType: 'meeting_justification',
      relatedEntityId: justification.id,
    })

    return {
      justification,
      attendance: result.attendance
        ? attendanceDto(result.attendance, result.member)
        : null,
      waivedFineId: result.waivedFineId,
    }
  }

  // ---------------------------------- Multas ------------------------------

  async listFines(
    associationId: string,
    query: ListFinesQuery,
    scope: { memberId: string | null; canSeeAll: boolean },
  ): Promise<{ data: FineDto[]; meta: ReturnType<typeof paginationMeta> }> {
    const manager = AppDataSource.manager
    const params: unknown[] = [associationId]
    const clauses = ['meeting.association_id = $1']

    if (!scope.canSeeAll) {
      if (!scope.memberId) return { data: [], meta: paginationMeta(query.page, query.limit, 0) }
      params.push(scope.memberId)
      clauses.push(`f.member_id = $${params.length}`)
    } else if (query.memberId) {
      params.push(query.memberId)
      clauses.push(`f.member_id = $${params.length}`)
    }

    if (query.status) {
      params.push(query.status)
      clauses.push(`f.status = $${params.length}`)
    }
    if (query.meetingId) {
      params.push(query.meetingId)
      clauses.push(`f.meeting_id = $${params.length}`)
    }

    const countRows = await manager.query<Array<{ total: string }>>(
      `SELECT COUNT(*)::text AS total ${FINE_FROM} WHERE ${clauses.join(' AND ')}`,
      params,
    )

    const dataParams = [...params, query.limit, (query.page - 1) * query.limit]
    const rows = await manager.query<FineRow[]>(
      `SELECT ${FINE_SELECT}
         ${FINE_FROM}
        WHERE ${clauses.join(' AND ')}
        ORDER BY f.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      dataParams,
    )

    const total = Number(countRows[0]?.total ?? 0)

    return {
      data: rows.map(fineDtoFromRow),
      meta: paginationMeta(query.page, query.limit, total),
    }
  }

  async getFine(associationId: string, fineId: string): Promise<FineDto> {
    const manager = AppDataSource.manager
    const row = await getFineRow(manager, associationId, fineId)
    const payments = await manager.query<
      Array<{
        receipt_id: string
        receipt_number: string
        applied_amount: string
        payment_method: string
        medio_pago: string
        penalty_amount: string
        received_on: Date
        status: string
      }>
    >(
      `SELECT receipt.id AS receipt_id,
              receipt.receipt_number,
              allocation.applied_amount::text AS applied_amount,
              receipt.payment_method,
              receipt.medio_pago,
              receipt.penalty_amount::text AS penalty_amount,
              receipt.received_on,
              receipt.status
         FROM finance.payment_allocations allocation
         INNER JOIN finance.payment_receipts receipt ON receipt.id = allocation.receipt_id
        WHERE allocation.fine_id = $1
        ORDER BY receipt.created_at ASC`,
      [fineId],
    )

    return {
      ...fineDtoFromRow(row),
      payments: payments.map((payment) => ({
        receiptId: payment.receipt_id,
        receiptNumber: payment.receipt_number,
        amount: payment.applied_amount,
        method: payment.payment_method,
        medioPago: payment.medio_pago,
        penalty: payment.penalty_amount,
        receivedOn: dateOnly(payment.received_on),
        status: payment.status,
      })),
    }
  }

  async fineOwner(associationId: string, fineId: string): Promise<string | null> {
    const rows = await AppDataSource.query<Array<{ member_id: string }>>(
      `SELECT f.member_id
         FROM governance.fines f
         INNER JOIN governance.meetings meeting ON meeting.id = f.meeting_id
        WHERE f.id = $1 AND meeting.association_id = $2`,
      [fineId, associationId],
    )

    return rows[0]?.member_id ?? null
  }

  async generateFines(
    associationId: string,
    meetingId: string,
    input: GenerateFinesInput,
    context: AuditContext,
  ): Promise<{
    generated: FineDto[]
    skippedReason: string | null
    meetingId: string
  }> {
    const result = await AppDataSource.transaction(async (manager) => {
      const meeting = await manager.findOne(Meeting, {
        where: { id: meetingId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!meeting) {
        throw new AppError(404, 'MEETING_NOT_FOUND', 'La reunión no existe en esta organización.')
      }
      if (
        meeting.status !== GovernanceMeetingStatus.PUBLISHED &&
        meeting.status !== GovernanceMeetingStatus.COMPLETED
      ) {
        throw new AppError(
          409,
          'MEETING_NOT_OPEN_FOR_FINES',
          'Solo una reunión publicada o cerrada permite generar multas.',
        )
      }

      const policy = await activeFinePolicy(manager, associationId)
      const generation = await generateFinesForMeeting(manager, meeting, policy, context, {
        includeLate: input.includeLate,
        reason: input.reason ?? null,
      })

      return {
        ids: generation.generated.map((fine) => fine.id),
        skippedReason: generation.reason,
      }
    })

    const generated: FineDto[] = []
    for (const id of result.ids) {
      generated.push(await this.getFine(associationId, id))
    }

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.fines_generated',
      entitySchema: 'governance',
      entityTable: 'fines',
      entityId: meetingId,
      after: {
        meetingId,
        generated: generated.length,
        fineIds: generated.map((fine) => fine.id),
        skippedReason: result.skippedReason,
        includeLate: input.includeLate,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return {
      generated,
      skippedReason: result.skippedReason,
      meetingId,
    }
  }

  async approveFine(
    associationId: string,
    fineId: string,
    note: string | undefined,
    context: AuditContext,
  ): Promise<FineDto> {
    const before = await this.getFine(associationId, fineId)

    await AppDataSource.transaction(async (manager) => {
      const fine = await manager.findOne(Fine, {
        where: { id: fineId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!fine) throw new AppError(404, 'FINE_NOT_FOUND', 'La multa no existe.')

      if (fine.status === GovernanceFineStatus.APPROVED) return

      if (
        fine.status !== GovernanceFineStatus.PROPOSED &&
        fine.status !== GovernanceFineStatus.PENDING_APPROVAL
      ) {
        throw new AppError(
          409,
          'FINE_NOT_APPROVABLE',
          `No se puede aprobar una multa en estado "${fine.status}".`,
        )
      }

      fine.status = GovernanceFineStatus.APPROVED
      fine.approvedBy = context.actorUserId
      fine.approvedAt = new Date()
      await manager.save(fine)
    })

    const after = await this.getFine(associationId, fineId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.fine_approved',
      entitySchema: 'governance',
      entityTable: 'fines',
      entityId: fineId,
      before: { status: before.status },
      after: { status: after.status },
      reason: note ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async exemptFine(
    associationId: string,
    fineId: string,
    reason: string,
    context: AuditContext,
  ): Promise<FineDto> {
    const before = await this.getFine(associationId, fineId)

    await AppDataSource.transaction(async (manager) => {
      const fine = await manager.findOne(Fine, {
        where: { id: fineId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!fine) throw new AppError(404, 'FINE_NOT_FOUND', 'La multa no existe.')

      if (fine.status === GovernanceFineStatus.WAIVED) return
      if (fine.status === GovernanceFineStatus.PAID) {
        throw new AppError(409, 'FINE_ALREADY_PAID', 'Una multa pagada no puede exonerarse.')
      }
      if (fine.status === GovernanceFineStatus.CANCELLED) {
        throw new AppError(409, 'FINE_CANCELLED', 'La multa está cancelada.')
      }

      fine.status = GovernanceFineStatus.WAIVED
      fine.approvedBy = context.actorUserId
      fine.approvedAt = new Date()
      await manager.save(fine)
    })

    const after = await this.getFine(associationId, fineId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.fine_exempted',
      entitySchema: 'governance',
      entityTable: 'fines',
      entityId: fineId,
      before: { status: before.status },
      after: { status: after.status },
      reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async payFine(
    associationId: string,
    fineId: string,
    input: PayFineInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ): Promise<{
    fine: FineDto
    created: boolean
    receiptId: string | null
    accounting: FinePaymentAccounting | null
  }> {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const reservation = await beginIdempotency(manager, {
        associationId,
        actorUserId: context.actorUserId,
        operation: 'governance.fine.pay',
        key: idempotencyKey ?? input.idempotencyKey,
        request: {
          fineId,
          amount: input.amount,
          method: input.method,
          paidAt: input.paidAt ?? null,
          externalReference: input.externalReference ?? null,
        },
      })

      if (reservation.existingResourceId) {
        return {
          fineId,
          created: false,
          receiptId: reservation.existingResourceId,
          accounting: null,
        }
      }

      const fine = await manager.findOne(Fine, {
        where: { id: fineId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!fine) throw new AppError(404, 'FINE_NOT_FOUND', 'La multa no existe.')

      const meeting = await manager.findOne(Meeting, {
        where: { id: fine.meetingId, associationId },
      })
      if (!meeting) {
        throw new AppError(404, 'FINE_NOT_FOUND', 'La multa no existe en esta organización.')
      }

      if (fine.status === GovernanceFineStatus.PAID) {
        throw new AppError(409, 'FINE_ALREADY_PAID', 'La multa ya está pagada.')
      }
      if (fine.status !== GovernanceFineStatus.APPROVED) {
        throw new AppError(
          409,
          'FINE_NOT_APPROVED',
          'Solo una multa aprobada puede pagarse.',
        )
      }

      const amountCents = moneyToCents(input.amount)
      const totalCents = moneyToCents(fine.amount)
      const paidCents = moneyToCents(fine.paidAmount)
      const pendingCents = Math.max(totalCents - paidCents, 0)

      if (amountCents > pendingCents) {
        throw new AppError(
          422,
          'FINE_PAYMENT_EXCEEDS_PENDING',
          'El monto excede el saldo pendiente de la multa.',
          [
            {
              field: 'amount',
              message: `Pendiente: ${centsToMoney(pendingCents)}; recibido: ${centsToMoney(amountCents)}.`,
            },
          ],
        )
      }

      const fund = await getFundForUpdate(manager, associationId, 'fine')
      const accounts = await getFundAccounts(manager, fund)
      const bookedOn = input.paidAt ?? todayIso()
      await assertPeriodOpen(manager, fund.id, bookedOn)

      const cashBeforeCents = moneyToCents(await cashBalance(manager, accounts.cash.id))
      const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
      const receiptNumber = await nextReceiptNumber(manager, associationId)

      const { entry } = await createJournalEntry(manager, {
        fundId: fund.id,
        entryNumber,
        bookedOn,
        description: `Pago de multa ${fine.id.slice(0, 8)} · ${meeting.title}`,
        sourceType: 'governance_fine_payment',
        sourceId: fine.id,
        createdBy: context.actorUserId ?? fine.proposedBy,
        postedBy: context.actorUserId ?? fine.proposedBy,
        lines: [
          {
            accountId: accounts.cash.id,
            memberId: fine.memberId,
            debitCents: amountCents,
            creditCents: 0,
            note: `Multa ${fine.id.slice(0, 8)}`,
          },
          {
            accountId: accounts.income.id,
            memberId: fine.memberId,
            debitCents: 0,
            creditCents: amountCents,
            note: `Multa ${fine.id.slice(0, 8)}`,
          },
        ],
      })

      const receipt = await manager.save(
        manager.create(PaymentReceipt, {
          associationId,
          fundId: fund.id,
          memberId: fine.memberId,
          receiptNumber,
          paymentKind: 'fine_payment',
          grossAmount: centsToMoney(amountCents),
          paymentMethod: input.method,
          medioPago: medioPagoFor(input.method),
          capitalAmount: '0.00',
          interestAmount: '0.00',
          penaltyAmount: centsToMoney(amountCents),
          externalReference: input.externalReference ?? null,
          receivedOn: bookedOn,
          status: FinancePaymentStatus.CONFIRMED,
          receivedBy: context.actorUserId,
          confirmedBy: context.actorUserId,
          confirmedAt: new Date(),
          reversalOfId: null,
          journalEntryId: entry.id,
          idempotencyKeyHmac: (idempotencyKey ?? input.idempotencyKey)
            ? hmacHex((idempotencyKey ?? input.idempotencyKey) as string)
            : null,
        }),
      )

      await manager.query(
        'UPDATE finance.journal_entries SET source_id = $1 WHERE id = $2',
        [receipt.id, entry.id],
      )

      await manager.save(
        manager.create(PaymentAllocation, {
          receiptId: receipt.id,
          contributionDueId: null,
          loanInstallmentId: null,
          premiumObligationId: null,
          fineId,
          interestAccrualId: null,
          appliedAmount: centsToMoney(amountCents),
          principalComponent: '0.00',
          interestComponent: '0.00',
          penaltyComponent: centsToMoney(amountCents),
        }),
      )

      const newPaidCents = paidCents + amountCents
      fine.paidAmount = centsToMoney(newPaidCents)
      fine.status =
        newPaidCents >= totalCents ? GovernanceFineStatus.PAID : GovernanceFineStatus.APPROVED
      if (!fine.approvedBy) {
        fine.approvedBy = context.actorUserId
        fine.approvedAt = new Date()
      }
      await manager.save(fine)

      await completeIdempotency(manager, reservation.record, receipt.id, 201)

      return {
        fineId,
        created: true,
        receiptId: receipt.id,
        accounting: {
          receiptId: receipt.id,
          receiptNumber,
          journalEntryId: entry.id,
          journalEntryNumber: entry.entryNumber,
          amount: centsToMoney(amountCents),
          cashBefore: centsToMoney(cashBeforeCents),
          cashAfter: centsToMoney(cashBeforeCents + amountCents),
          fundCode: fund.code,
          ledgerBalanced: true,
          debits: centsToMoney(amountCents),
          credits: centsToMoney(amountCents),
        },
      }
    })

    const fine = await this.getFine(associationId, fineId)

    if (result.created && result.accounting) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'governance.fine_paid',
        entitySchema: 'governance',
        entityTable: 'fines',
        entityId: fineId,
        after: {
          memberId: fine.memberId,
          meetingId: fine.meetingId,
          amount: result.accounting.amount,
          fineStatus: fine.status,
          fundCode: result.accounting.fundCode,
          cashBefore: result.accounting.cashBefore,
          cashAfter: result.accounting.cashAfter,
          journalEntryId: result.accounting.journalEntryId,
          journalEntryNumber: result.accounting.journalEntryNumber,
          receiptId: result.accounting.receiptId,
          receiptNumber: result.accounting.receiptNumber,
          ledgerBalanced: result.accounting.ledgerBalanced,
        },
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })
    }

    return {
      fine,
      created: result.created,
      receiptId: result.receiptId,
      accounting: result.accounting,
    }
  }

  // -------------------------------- Reglas ---------------------------------

  async getFineRules(associationId: string): Promise<FineRulesDto> {
    const policy = await activeFinePolicy(AppDataSource.manager, associationId)
    return fineRulesDto(policy, associationId)
  }

  async putFineRules(
    associationId: string,
    input: FineRulesInput,
    context: AuditContext,
  ): Promise<FineRulesDto> {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const latest = await manager.findOne(FinePolicy, {
        where: { associationId },
        order: { version: 'DESC' },
        lock: { mode: 'pessimistic_write' },
      })

      const today = todayIso()
      const nextValues = {
        enabled: input.enabled ?? latest?.enabled ?? false,
        fineAmount: input.fineAmount ?? latest?.fineAmount ?? '0.00',
        mandatoryMeetingTypes:
          input.mandatoryMeetingTypes ??
          stringArray(latest?.mandatoryMeetingTypes ?? []),
        justificationDays:
          input.justificationDays ?? latest?.justificationDays ?? 0,
        requiresApproval: input.requiresApproval ?? latest?.requiresApproval ?? true,
      }

      // Si ya existe una versión vigente desde hoy, se actualiza en sitio para no
      // dejar una versión histórica con vigencia invertida. En caso contrario se
      // crea una nueva versión y se cierra la anterior el día anterior. Se usa SQL
      // directo para que el @VersionColumn no convierta la edición en otra versión.
      if (latest && dateOnly(latest.effectiveFrom) === today) {
        await manager.query(
          `UPDATE governance.fine_policies
              SET enabled = $1,
                  fine_amount = $2,
                  mandatory_meeting_types = $3::jsonb,
                  justification_days = $4,
                  requires_approval = $5,
                  approved_by = $6
            WHERE id = $7`,
          [
            nextValues.enabled,
            nextValues.fineAmount,
            JSON.stringify(nextValues.mandatoryMeetingTypes),
            nextValues.justificationDays,
            nextValues.requiresApproval,
            context.actorUserId,
            latest.id,
          ],
        )
        return latest.id
      }

      if (latest && !latest.effectiveTo) {
        await manager.query(
          'UPDATE governance.fine_policies SET effective_to = $1 WHERE id = $2',
          [dayBefore(today), latest.id],
        )
      }

      const created = await manager.save(
        manager.create(FinePolicy, {
          associationId,
          version: (latest?.version ?? 0) + 1,
          enabled: nextValues.enabled,
          fineAmount: nextValues.fineAmount,
          mandatoryMeetingTypes: nextValues.mandatoryMeetingTypes,
          justificationDays: nextValues.justificationDays,
          requiresApproval: nextValues.requiresApproval,
          effectiveFrom: today,
          effectiveTo: null,
          approvedBy: context.actorUserId,
        }),
      )

      return created.id
    })

    const after = await this.getFineRules(associationId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'governance.fine_rules_updated',
      entitySchema: 'governance',
      entityTable: 'fine_policies',
      entityId: result,
      after: {
        enabled: after.enabled,
        fineAmount: after.fineAmount,
        mandatoryMeetingTypes: after.mandatoryMeetingTypes,
        justificationDays: after.justificationDays,
        requiresApproval: after.requiresApproval,
        version: after.version,
      },
      reason: input.reason ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }
}

export const governanceService = new GovernanceService()
