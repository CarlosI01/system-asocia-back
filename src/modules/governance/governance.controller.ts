import type { Request } from 'express'
import {
  findMemberIdForUser,
  hasAnyPermission,
} from '../authorization/authorization.service'
import { AppError } from '../../utils/AppError'
import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import { governanceService } from './governance.service'
import {
  activityStatusChangeSchema,
  approveFineSchema,
  attendanceBulkSchema,
  attendanceRecordSchema,
  cancelMeetingSchema,
  closeMeetingSchema,
  createActivitySchema,
  createJustificationSchema,
  createMeetingSchema,
  exemptFineSchema,
  fineRulesSchema,
  generateFinesSchema,
  idParamSchema,
  listActivitiesQuerySchema,
  listFinesQuerySchema,
  listJustificationsQuerySchema,
  listMeetingsQuerySchema,
  parseGovernanceInput,
  payFineSchema,
  respondMeetingSchema,
  reviewJustificationSchema,
  updateActivitySchema,
  updateMeetingSchema,
  type ActivityStatusChangeInput,
  type AttendanceBulkInput,
  type AttendanceRecordInput,
  type CancelMeetingInput,
  type CloseMeetingInput,
  type CreateActivityInput,
  type CreateJustificationInput,
  type CreateMeetingInput,
  type FineRulesInput,
  type GenerateFinesInput,
  type ListActivitiesQuery,
  type ListFinesQuery,
  type ListJustificationsQuery,
  type ListMeetingsQuery,
  type PayFineInput,
  type RespondMeetingInput,
  type ReviewJustificationInput,
  type UpdateActivityInput,
  type UpdateMeetingInput,
} from './governance.schema'

export const FULL_GOVERNANCE_ACCESS_PERMISSIONS = [
  'governance.read',
  'governance.manage',
  'members.manage',
  'fines.review',
  'fines.approve',
  'fines.collect',
] as const

function userIdFrom(req: Request): string {
  if (!req.user) {
    throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
  }

  return req.user.sub
}

function idFrom(req: Request, name: string): string {
  const value = (req.params as Record<string, string | undefined>)[name]
  return parseGovernanceInput(idParamSchema, value)
}

function body<T>(req: Request): T {
  return req.body as T
}

async function governanceScope(req: Request) {
  const associationId = associationIdFrom(req)
  const canSeeAll = hasAnyPermission(req.authz!, [...FULL_GOVERNANCE_ACCESS_PERMISSIONS])
  const memberId = canSeeAll ? null : await findMemberIdForUser(userIdFrom(req), associationId)

  return { associationId, canSeeAll, memberId }
}

function assertMemberScope(
  scope: { canSeeAll: boolean; memberId: string | null },
  requestedMemberId: string | undefined,
): string | null {
  if (scope.canSeeAll) return requestedMemberId ?? null

  if (!scope.memberId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'El usuario no tiene un socio vinculado para consultar información de gobernanza.',
    )
  }

  if (requestedMemberId && requestedMemberId !== scope.memberId) {
    throw new AppError(403, 'FORBIDDEN', 'No puedes consultar información de otro socio.')
  }

  return scope.memberId
}

export const governanceController = {
  // ------------------------------ Actividades -----------------------------

  listActivities: asyncHandler(async (req, res) => {
    const query = parseGovernanceInput(
      listActivitiesQuerySchema,
      req.query,
    ) as ListActivitiesQuery
    const result = await governanceService.listActivities(associationIdFrom(req), query)
    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),

  getActivity: asyncHandler(async (req, res) => {
    const data = await governanceService.getActivity(
      associationIdFrom(req),
      idFrom(req, 'activityId'),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  createActivity: asyncHandler(async (req, res) => {
    const data = await governanceService.createActivity(
      associationIdFrom(req),
      body<CreateActivityInput>(req),
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  updateActivity: asyncHandler(async (req, res) => {
    const data = await governanceService.updateActivity(
      associationIdFrom(req),
      idFrom(req, 'activityId'),
      body<UpdateActivityInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  setActivityStatus: asyncHandler(async (req, res) => {
    const data = await governanceService.setActivityStatus(
      associationIdFrom(req),
      idFrom(req, 'activityId'),
      body<ActivityStatusChangeInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  // -------------------------------- Reuniones -----------------------------

  listMeetings: asyncHandler(async (req, res) => {
    const query = parseGovernanceInput(
      listMeetingsQuerySchema,
      req.query,
    ) as ListMeetingsQuery
    const result = await governanceService.listMeetings(associationIdFrom(req), query)
    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),

  listMyMeetings: asyncHandler(async (req, res) => {
    const query = parseGovernanceInput(
      listMeetingsQuerySchema,
      req.query,
    ) as ListMeetingsQuery
    const associationId = associationIdFrom(req)
    const memberId = await findMemberIdForUser(userIdFrom(req), associationId)
    const result = await governanceService.listMyMeetings(associationId, memberId, query)
    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),

  createMeeting: asyncHandler(async (req, res) => {
    const data = await governanceService.createMeeting(
      associationIdFrom(req),
      body<CreateMeetingInput>(req),
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  getMeeting: asyncHandler(async (req, res) => {
    const associationId = associationIdFrom(req)
    const canSeeAll = hasAnyPermission(req.authz!, [
      'governance.read',
      'governance.manage',
      'members.manage',
      'attendance.record',
      'fines.review',
      'fines.approve',
      'fines.collect',
    ])
    const memberId = canSeeAll ? null : await findMemberIdForUser(userIdFrom(req), associationId)
    const data = await governanceService.getMeeting(
      associationId,
      idFrom(req, 'meetingId'),
      { memberId, canSeeAll },
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  updateMeeting: asyncHandler(async (req, res) => {
    const data = await governanceService.updateMeeting(
      associationIdFrom(req),
      idFrom(req, 'meetingId'),
      body<UpdateMeetingInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  publishMeeting: asyncHandler(async (req, res) => {
    const data = await governanceService.publishMeeting(
      associationIdFrom(req),
      idFrom(req, 'meetingId'),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  cancelMeeting: asyncHandler(async (req, res) => {
    const data = await governanceService.cancelMeeting(
      associationIdFrom(req),
      idFrom(req, 'meetingId'),
      body<CancelMeetingInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  closeMeeting: asyncHandler(async (req, res) => {
    const result = await governanceService.closeMeeting(
      associationIdFrom(req),
      idFrom(req, 'meetingId'),
      body<CloseMeetingInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({
      data: result.meeting,
      generatedFines: result.generatedFines,
      fineGenerationReason: result.fineGenerationReason,
      traceId: req.traceId,
    })
  }),

  respondMeeting: asyncHandler(async (req, res) => {
    const associationId = associationIdFrom(req)
    const memberId = await findMemberIdForUser(userIdFrom(req), associationId)
    if (!memberId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'El usuario no tiene un socio vinculado para responder la reunión.',
      )
    }
    const data = await governanceService.respondMeeting(
      associationId,
      idFrom(req, 'meetingId'),
      memberId,
      body<RespondMeetingInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  // -------------------------------- Asistencia ----------------------------

  listAttendance: asyncHandler(async (req, res) => {
    const data = await governanceService.listAttendance(
      associationIdFrom(req),
      idFrom(req, 'meetingId'),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  replaceAttendance: asyncHandler(async (req, res) => {
    const data = await governanceService.recordAttendance(
      associationIdFrom(req),
      idFrom(req, 'meetingId'),
      body<AttendanceBulkInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  recordAttendance: asyncHandler(async (req, res) => {
    const data = await governanceService.recordSingleAttendance(
      associationIdFrom(req),
      idFrom(req, 'meetingId'),
      body<AttendanceRecordInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  // ------------------------------ Justificaciones -------------------------

  listJustifications: asyncHandler(async (req, res) => {
    const query = parseGovernanceInput(
      listJustificationsQuerySchema,
      req.query,
    ) as ListJustificationsQuery
    const scope = await governanceScope(req)
    const memberId = assertMemberScope(scope, query.memberId)
    const result = await governanceService.listJustifications(
      scope.associationId,
      { ...query, memberId: memberId ?? undefined },
      { memberId: scope.memberId, canSeeAll: scope.canSeeAll },
    )
    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),

  getJustification: asyncHandler(async (req, res) => {
    const data = await governanceService.getJustification(
      associationIdFrom(req),
      idFrom(req, 'justificationId'),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  createJustification: asyncHandler(async (req, res) => {
    const scope = await governanceScope(req)
    const input = body<CreateJustificationInput>(req)
    const memberId = input.memberId ?? scope.memberId

    if (!memberId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'El usuario no tiene un socio vinculado para presentar la justificación.',
      )
    }
    assertMemberScope(scope, memberId)

    const data = await governanceService.createJustification(
      scope.associationId,
      input,
      memberId,
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  reviewJustification: asyncHandler(async (req, res) => {
    const data = await governanceService.reviewJustification(
      associationIdFrom(req),
      idFrom(req, 'justificationId'),
      body<ReviewJustificationInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  // --------------------------------- Multas -------------------------------

  listFines: asyncHandler(async (req, res) => {
    const query = parseGovernanceInput(listFinesQuerySchema, req.query) as ListFinesQuery
    const scope = await governanceScope(req)
    const memberId = assertMemberScope(scope, query.memberId)
    const result = await governanceService.listFines(
      scope.associationId,
      { ...query, memberId: memberId ?? undefined },
      { memberId: scope.memberId, canSeeAll: scope.canSeeAll },
    )
    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),

  getFine: asyncHandler(async (req, res) => {
    const data = await governanceService.getFine(associationIdFrom(req), idFrom(req, 'fineId'))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  generateFines: asyncHandler(async (req, res) => {
    const result = await governanceService.generateFines(
      associationIdFrom(req),
      idFrom(req, 'meetingId'),
      body<GenerateFinesInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({
      data: result.generated,
      meta: {
        meetingId: result.meetingId,
        generated: result.generated.length,
        skippedReason: result.skippedReason,
      },
      traceId: req.traceId,
    })
  }),

  approveFine: asyncHandler(async (req, res) => {
    const bodyValue = body<{ note?: string }>(req)
    const data = await governanceService.approveFine(
      associationIdFrom(req),
      idFrom(req, 'fineId'),
      bodyValue.note,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  exemptFine: asyncHandler(async (req, res) => {
    const bodyValue = body<{ reason: string }>(req)
    const data = await governanceService.exemptFine(
      associationIdFrom(req),
      idFrom(req, 'fineId'),
      bodyValue.reason,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  payFine: asyncHandler(async (req, res) => {
    const result = await governanceService.payFine(
      associationIdFrom(req),
      idFrom(req, 'fineId'),
      body<PayFineInput>(req),
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )

    res.status(result.created ? 201 : 200).json({
      data: result.fine,
      accounting: result.accounting,
      idempotentReplay: !result.created,
      traceId: req.traceId,
    })
  }),

  getFineRules: asyncHandler(async (req, res) => {
    const data = await governanceService.getFineRules(associationIdFrom(req))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  putFineRules: asyncHandler(async (req, res) => {
    const data = await governanceService.putFineRules(
      associationIdFrom(req),
      body<FineRulesInput>(req),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),
}

export const governanceSchemas = {
  createActivitySchema,
  updateActivitySchema,
  activityStatusChangeSchema,
  createMeetingSchema,
  updateMeetingSchema,
  cancelMeetingSchema,
  closeMeetingSchema,
  respondMeetingSchema,
  attendanceBulkSchema,
  attendanceRecordSchema,
  createJustificationSchema,
  reviewJustificationSchema,
  generateFinesSchema,
  approveFineSchema,
  exemptFineSchema,
  payFineSchema,
  fineRulesSchema,
}
