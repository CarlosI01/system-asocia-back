import type { Request } from 'express'
import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import {
  requireAnyPermission,
  requirePermission,
} from '../../middlewares/requirePermission'
import { requireSelfOrPermission } from '../../middlewares/requireSelfOrPermission'
import { validateBody } from '../../middlewares/validateBody'
import { associationIdFrom } from '../../utils/requestContext'
import { findMemberIdForUser } from '../authorization/authorization.service'
import { governanceController } from './governance.controller'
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
  payFineSchema,
  respondMeetingSchema,
  reviewJustificationSchema,
  updateActivitySchema,
  updateMeetingSchema,
} from './governance.schema'
import { governanceService } from './governance.service'

function meetingOwner(req: Request) {
  return governanceService
    .isMeetingInvitee(
      associationIdFrom(req),
      req.params.meetingId ?? '',
      req.user?.sub ?? '',
    )
    .then((memberId) => ({ memberId }))
}

function justificationOwner(req: Request) {
  return governanceService
    .justificationOwner(associationIdFrom(req), req.params.justificationId ?? '')
    .then((memberId) => ({ memberId }))
}

function fineOwner(req: Request) {
  return governanceService
    .fineOwner(associationIdFrom(req), req.params.fineId ?? '')
    .then((memberId) => ({ memberId }))
}

async function currentOrBodyMemberOwner(req: Request) {
  const bodyMemberId = (req.body as { memberId?: string } | undefined)?.memberId?.trim()
  if (bodyMemberId) return { memberId: bodyMemberId }

  const memberId = await findMemberIdForUser(
    req.user?.sub ?? '',
    associationIdFrom(req),
  )

  return { memberId }
}

const GOVERNANCE_READ = ['governance.read', 'governance.manage'] as const
const GOVERNANCE_READ_OR_MEETINGS = [
  'governance.read',
  'governance.manage',
  'meetings.create',
  'attendance.record',
  'fines.review',
  'fines.approve',
  'fines.collect',
] as const
const FINE_READ = [
  'fines.review',
  'fines.collect',
  'fines.approve',
  'fines.read',
  'meetings.respond',
  'member.own',
] as const

export const governanceRouter = Router()

/**
 * @openapi
 * /api/v1/governance/activities:
 *   get:
 *     tags: [Governance]
 *     summary: Lista actividades de gobernanza
 *     description: Requiere `governance.read` o `governance.manage`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [pending, in_progress, completed, cancelled] } }
 *       - { in: query, name: priority, schema: { type: string, enum: [low, normal, high, urgent] } }
 *       - { in: query, name: ownerMemberId, schema: { type: string, format: uuid } }
 *       - { in: query, name: search, schema: { type: string } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *     responses:
 *       200: { description: Actividades paginadas }
 *       403: { description: Permiso insuficiente }
 *   post:
 *     tags: [Governance]
 *     summary: Crea una actividad o la programa
 *     description: Requiere `governance.manage`. Acepta `date`/`startsAt`, `dueAt`, `owner`/`ownerMemberId` y `assigneeIds`.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Actividad creada }
 *       422: { description: Datos inválidos }
 */
governanceRouter.get(
  '/activities',
  authenticateJwt,
  requireAnyPermission(...GOVERNANCE_READ),
  governanceController.listActivities,
)

governanceRouter.post(
  '/activities',
  authenticateJwt,
  requirePermission('governance.manage'),
  validateBody(createActivitySchema),
  governanceController.createActivity,
)

/**
 * @openapi
 * /api/v1/governance/activities/{activityId}:
 *   get:
 *     tags: [Governance]
 *     summary: Detalle de una actividad
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: activityId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Actividad con responsables }
 *       404: { description: Actividad inexistente }
 *   patch:
 *     tags: [Governance]
 *     summary: Edita o reprograma una actividad
 *     description: Requiere `governance.manage`. Valida transiciones de estado y socios responsables.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: activityId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Actividad actualizada }
 *       409: { description: Transición inválida }
 */
governanceRouter.get(
  '/activities/:activityId',
  authenticateJwt,
  requireAnyPermission(...GOVERNANCE_READ),
  governanceController.getActivity,
)

governanceRouter.patch(
  '/activities/:activityId',
  authenticateJwt,
  requirePermission('governance.manage'),
  validateBody(updateActivitySchema),
  governanceController.updateActivity,
)

/**
 * @openapi
 * /api/v1/governance/activities/{activityId}/status:
 *   post:
 *     tags: [Governance]
 *     summary: Finaliza o cancela una actividad
 *     description: Requiere `governance.manage`. Transiciones válidas pending→in_progress/completed/cancelled e in_progress→pending/completed/cancelled.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: activityId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Estado actualizado }
 *       409: { description: Transición inválida }
 */
governanceRouter.post(
  '/activities/:activityId/status',
  authenticateJwt,
  requirePermission('governance.manage'),
  validateBody(activityStatusChangeSchema),
  governanceController.setActivityStatus,
)

/**
 * @openapi
 * /api/v1/governance/meetings:
 *   get:
 *     tags: [Governance]
 *     summary: Lista todas las reuniones de la organización
 *     description: Requiere `governance.read`, `governance.manage` o algún permiso de reuniones/multas.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [draft, published, completed, cancelled] } }
 *       - { in: query, name: type, schema: { type: string, example: assembly } }
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *       - { in: query, name: search, schema: { type: string } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *     responses:
 *       200: { description: Reuniones paginadas con conteos }
 *   post:
 *     tags: [Governance]
 *     summary: Programa una reunión en borrador
 *     description: |
 *       Requiere `meetings.create`. Crea la reunión con estado `draft`, agenda,
 *       convocados (`inviteeIds`/`memberIds`), plazo de confirmación y documentos.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Reunión creada }
 *       422: { description: Fechas o socios inválidos }
 */
governanceRouter.get(
  '/meetings',
  authenticateJwt,
  requireAnyPermission(...GOVERNANCE_READ_OR_MEETINGS),
  governanceController.listMeetings,
)

governanceRouter.post(
  '/meetings',
  authenticateJwt,
  requirePermission('meetings.create'),
  validateBody(createMeetingSchema),
  governanceController.createMeeting,
)

/**
 * @openapi
 * /api/v1/governance/meetings/{meetingId}:
 *   get:
 *     tags: [Governance]
 *     summary: Detalle completo de una reunión
 *     description: Devuelve convocados, respuestas, asistencia, justificaciones, multas, minutas y acuerdos.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Reunión con detalle }
 *       404: { description: Reunión inexistente }
 *   patch:
 *     tags: [Governance]
 *     summary: Edita una reunión en borrador
 *     description: Requiere `governance.manage`. Solo en `draft`; acepta `version`/`expectedUpdatedAt` para control optimista.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Reunión actualizada }
 *       409: { description: Reunión no editable o conflicto de versión }
 */
governanceRouter.get(
  '/meetings/:meetingId',
  authenticateJwt,
  requireAnyPermission(...GOVERNANCE_READ_OR_MEETINGS),
  governanceController.getMeeting,
)

governanceRouter.patch(
  '/meetings/:meetingId',
  authenticateJwt,
  requirePermission('governance.manage'),
  validateBody(updateMeetingSchema),
  governanceController.updateMeeting,
)

/**
 * @openapi
 * /api/v1/governance/meetings/{meetingId}/publish:
 *   post:
 *     tags: [Governance]
 *     summary: Publica una reunión y habilita respuestas
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Reunión publicada }
 *       409: { description: La reunión no está en borrador }
 */
governanceRouter.post(
  '/meetings/:meetingId/publish',
  authenticateJwt,
  requirePermission('meetings.create'),
  governanceController.publishMeeting,
)

/**
 * @openapi
 * /api/v1/governance/meetings/{meetingId}/cancel:
 *   post:
 *     tags: [Governance]
 *     summary: Cancela una reunión en borrador o publicada
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Reunión cancelada }
 *       409: { description: Estado no cancelable }
 */
governanceRouter.post(
  '/meetings/:meetingId/cancel',
  authenticateJwt,
  requirePermission('governance.manage'),
  validateBody(cancelMeetingSchema),
  governanceController.cancelMeeting,
)

/**
 * @openapi
 * /api/v1/governance/meetings/{meetingId}/close:
 *   post:
 *     tags: [Governance]
 *     summary: Cierra una reunión publicada
 *     description: |
 *       Requiere `governance.manage`. Registra minuta y acuerdos, marca la reunión
 *       como `completed` y, si `generateFines=true`, genera multas para ausentes sin
 *       justificación aprobada según la política vigente.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Reunión cerrada con minuta y multas }
 *       409: { description: La reunión no está publicada }
 */
governanceRouter.post(
  '/meetings/:meetingId/close',
  authenticateJwt,
  requirePermission('governance.manage'),
  validateBody(closeMeetingSchema),
  governanceController.closeMeeting,
)

/**
 * @openapi
 * /api/v1/governance/meetings/{meetingId}/attendance:
 *   get:
 *     tags: [Governance]
 *     summary: Consulta la asistencia registrada
 *     description: Requiere `attendance.record`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Registros de asistencia }
 *   put:
 *     tags: [Governance]
 *     summary: Registra asistencia masiva (presente, ausente, tardanza, justificado)
 *     description: |
 *       Requiere `attendance.record`. Hace upsert por reunión/socio para no duplicar.
 *       Solo admite socios invitados y exige justificación aprobada para `justified`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Asistencia registrada }
 *       422: { description: Socio no invitado o justificación no aprobada }
 *   post:
 *     tags: [Governance]
 *     summary: Registra la asistencia individual de un socio
 *     description: Requiere `attendance.record`. Misma validación que el registro masivo.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Asistencia registrada }
 */
governanceRouter.get(
  '/meetings/:meetingId/attendance',
  authenticateJwt,
  requirePermission('attendance.record'),
  governanceController.listAttendance,
)

governanceRouter.put(
  '/meetings/:meetingId/attendance',
  authenticateJwt,
  requirePermission('attendance.record'),
  validateBody(attendanceBulkSchema),
  governanceController.replaceAttendance,
)

governanceRouter.post(
  '/meetings/:meetingId/attendance',
  authenticateJwt,
  requirePermission('attendance.record'),
  validateBody(attendanceRecordSchema),
  governanceController.recordAttendance,
)

/**
 * @openapi
 * /api/v1/governance/justifications:
 *   get:
 *     tags: [Governance]
 *     summary: Lista justificaciones de inasistencia
 *     description: Un socio solo ve las propias; gobernanza y multas ven el padrón completo.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [pending, approved, rejected] } }
 *       - { in: query, name: meetingId, schema: { type: string, format: uuid } }
 *       - { in: query, name: memberId, schema: { type: string, format: uuid } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *     responses:
 *       200: { description: Justificaciones paginadas }
 *   post:
 *     tags: [Governance]
 *     summary: Presenta una justificación de inasistencia
 *     description: |
 *       El socio solo puede presentarla para sí mismo (`requireSelfOrPermission`);
 *       administración puede indicar `memberId`. Valida invitación, plazo configurable
 *       y evita duplicados pendientes/aprobados.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Justificación pendiente }
 *       409: { description: Duplicada o ya aprobada }
 *       422: { description: Plazo vencido }
 */
governanceRouter.get(
  '/justifications',
  authenticateJwt,
  requireAnyPermission(
    'governance.read',
    'governance.manage',
    'fines.review',
    'fines.approve',
    'meetings.respond',
  ),
  governanceController.listJustifications,
)

governanceRouter.post(
  '/justifications',
  authenticateJwt,
  requireAnyPermission(
    'meetings.respond',
    'governance.manage',
    'fines.review',
    'fines.approve',
  ),
  requireSelfOrPermission('governance.manage', { owner: currentOrBodyMemberOwner }),
  validateBody(createJustificationSchema),
  governanceController.createJustification,
)

/**
 * @openapi
 * /api/v1/governance/justifications/{justificationId}:
 *   get:
 *     tags: [Governance]
 *     summary: Detalle de una justificación
 *     description: Acceso propio o `governance.manage`/`fines.*`; un socio no puede ver justificaciones ajenas.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: justificationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Justificación }
 *       403: { description: Justificación de otro socio }
 */
governanceRouter.get(
  '/justifications/:justificationId',
  authenticateJwt,
  requireAnyPermission(
    'governance.read',
    'governance.manage',
    'fines.review',
    'fines.approve',
    'meetings.respond',
  ),
  requireSelfOrPermission('governance.manage', { owner: justificationOwner }),
  governanceController.getJustification,
)

/**
 * @openapi
 * /api/v1/governance/justifications/{justificationId}/review:
 *   post:
 *     tags: [Governance]
 *     summary: Aprueba o rechaza una justificación
 *     description: |
 *       Requiere `fines.review` o `fines.approve`. Al aprobar, la asistencia pasa a
 *       `justified` y la multa pendiente del socio/reunión se exenta (`waived`) si
 *       aún no fue pagada.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: justificationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Justificación revisada con asistencia y multa exonerada }
 *       409: { description: Ya revisada }
 */
governanceRouter.post(
  '/justifications/:justificationId/review',
  authenticateJwt,
  requireAnyPermission('fines.review', 'fines.approve'),
  validateBody(reviewJustificationSchema),
  governanceController.reviewJustification,
)

/**
 * @openapi
 * /api/v1/governance/fine-rules:
 *   get:
 *     tags: [Governance]
 *     summary: Consulta la política vigente de multas
 *     description: Devuelve la versión vigente o valores por defecto con `enabled=false`.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Política de multas }
 *   put:
 *     tags: [Governance]
 *     summary: Actualiza la política de multas
 *     description: Requiere `fines.approve`. Versiona la política y audita el cambio.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Política actualizada }
 */
governanceRouter.get(
  '/fine-rules',
  authenticateJwt,
  requireAnyPermission('governance.read', 'fines.review', 'fines.collect', 'fines.approve'),
  governanceController.getFineRules,
)

governanceRouter.put(
  '/fine-rules',
  authenticateJwt,
  requirePermission('fines.approve'),
  validateBody(fineRulesSchema),
  governanceController.putFineRules,
)

/**
 * @openapi
 * /api/v1/governance/meetings/{meetingId}/fines/generate:
 *   post:
 *     tags: [Governance]
 *     summary: Genera multas por inasistencia
 *     description: |
 *       Requiere `fines.review`. Genera una multa por socio ausente sin justificación
 *       aprobada. Es idempotente por la restricción única reunión/socio y solo aplica
 *       si la política está habilitada para el tipo de reunión.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Multas generadas y motivo de omisión si aplica }
 *       409: { description: Reunión no apta para multas }
 */
governanceRouter.post(
  '/meetings/:meetingId/fines/generate',
  authenticateJwt,
  requirePermission('fines.review'),
  validateBody(generateFinesSchema),
  governanceController.generateFines,
)

// ------------------------------- /meetings --------------------------------

export const meetingsRouter = Router()

/**
 * @openapi
 * /api/v1/meetings:
 *   get:
 *     tags: [Meetings]
 *     summary: Reuniones donde el socio autenticado está invitado
 *     description: Requiere `meetings.respond` o `governance.read`. Incluye respuesta y asistencia propias.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Reuniones del socio }
 */
meetingsRouter.get(
  '/',
  authenticateJwt,
  requireAnyPermission('meetings.respond', 'governance.read'),
  governanceController.listMyMeetings,
)

/**
 * @openapi
 * /api/v1/meetings/{meetingId}:
 *   get:
 *     tags: [Meetings]
 *     summary: Detalle de una reunión para el invitado
 *     description: |
 *       Un invitado solo puede consultar reuniones a las que fue convocado
 *       (`requireSelfOrPermission`); `governance.read` accede a todas.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Detalle de la reunión }
 *       403: { description: El socio no está invitado }
 */
meetingsRouter.get(
  '/:meetingId',
  authenticateJwt,
  requireAnyPermission('meetings.respond', 'governance.read'),
  requireSelfOrPermission('governance.read', { owner: meetingOwner }),
  governanceController.getMeeting,
)

/**
 * @openapi
 * /api/v1/meetings/{meetingId}/responses:
 *   post:
 *     tags: [Meetings]
 *     summary: Confirma o declina la asistencia
 *     description: |
 *       Requiere `meetings.respond`. Solo el invitado, con la reunión publicada y
 *       antes de `confirmationDeadline`. `cannot-attend` con `justification` crea
 *       una justificación pendiente.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Respuesta registrada }
 *       403: { description: El socio no está invitado }
 *       409: { description: Reunión no publicada o plazo vencido }
 */
meetingsRouter.post(
  '/:meetingId/responses',
  authenticateJwt,
  requirePermission('meetings.respond'),
  validateBody(respondMeetingSchema),
  governanceController.respondMeeting,
)

// --------------------------------- /fines ---------------------------------

export const finesRouter = Router()

/**
 * @openapi
 * /api/v1/fines:
 *   get:
 *     tags: [Fines]
 *     summary: Lista multas
 *     description: |
 *       `fines.review`, `fines.collect` o `fines.approve` ven el padrón completo;
 *       un socio solo ve sus propias multas. Filtros por estado, reunión y socio.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [proposed, pending_approval, approved, waived, paid, cancelled] } }
 *       - { in: query, name: meetingId, schema: { type: string, format: uuid } }
 *       - { in: query, name: memberId, schema: { type: string, format: uuid } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *     responses:
 *       200: { description: Multas paginadas }
 *       403: { description: Consulta de multas ajenas }
 */
finesRouter.get(
  '/',
  authenticateJwt,
  requireAnyPermission(...FINE_READ),
  governanceController.listFines,
)

/**
 * @openapi
 * /api/v1/fines/{fineId}:
 *   get:
 *     tags: [Fines]
 *     summary: Detalle de una multa con sus pagos
 *     description: Acceso propio o `fines.collect`/`fines.review`/`fines.approve`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: fineId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Multa con comprobantes }
 *       403: { description: Multa de otro socio }
 */
finesRouter.get(
  '/:fineId',
  authenticateJwt,
  requireAnyPermission(...FINE_READ),
  requireSelfOrPermission(['fines.collect', 'fines.read'], { owner: fineOwner }),
  governanceController.getFine,
)

/**
 * @openapi
 * /api/v1/fines/{fineId}/approve:
 *   post:
 *     tags: [Fines]
 *     summary: Aprueba una multa pendiente
 *     description: Requiere `fines.approve`. Acepta `note` opcional.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: fineId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Multa aprobada }
 *       409: { description: Estado no aprobable }
 */
finesRouter.post(
  '/:fineId/approve',
  authenticateJwt,
  requirePermission('fines.approve'),
  validateBody(approveFineSchema),
  governanceController.approveFine,
)

/**
 * @openapi
 * /api/v1/fines/{fineId}/exempt:
 *   post:
 *     tags: [Fines]
 *     summary: Exonera una multa
 *     description: Requiere `fines.approve`. No permite exonerar multas pagadas; conserva el registro.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: fineId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Multa exonerada }
 *       409: { description: Multa pagada o cancelada }
 */
finesRouter.post(
  '/:fineId/exempt',
  authenticateJwt,
  requirePermission('fines.approve'),
  validateBody(exemptFineSchema),
  governanceController.exemptFine,
)

/**
 * @openapi
 * /api/v1/fines/{fineId}/pay:
 *   post:
 *     tags: [Fines]
 *     summary: Paga o liquida una multa
 *     description: |
 *       Requiere `fines.collect` e `Idempotency-Key` (o `idempotencyKey` en el body).
 *       En una transacción atómica bloquea la multa y el fondo `fine`, valida el
 *       pendiente, registra comprobante e imputación, crea el asiento cuadrado
 *       débito caja / crédito ingreso y marca la multa como `paid` al completarse.
 *       Admite pagos parciales. El replay devuelve el mismo comprobante sin duplicar
 *       asientos.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: fineId, required: true, schema: { type: string, format: uuid } }
 *       - { in: header, name: Idempotency-Key, schema: { type: string } }
 *     responses:
 *       201: { description: Pago registrado con asiento contable }
 *       200: { description: Reintento idempotente sin duplicar el pago }
 *       409: { description: Multa no aprobada o ya pagada }
 *       422: { description: Monto excede el pendiente }
 */
finesRouter.post(
  '/:fineId/pay',
  authenticateJwt,
  requirePermission('fines.collect'),
  validateBody(payFineSchema),
  governanceController.payFine,
)
