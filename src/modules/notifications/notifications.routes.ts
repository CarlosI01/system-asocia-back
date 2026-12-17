import type { Request } from 'express'
import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requireSelfOrPermission } from '../../middlewares/requireSelfOrPermission'
import { associationIdFrom } from '../../utils/requestContext'
import { findMemberIdForUser } from '../authorization/authorization.service'
import { notificationsController } from './notifications.controller'
import { notificationsService } from './notifications.service'

export const notificationsRouter = Router()

async function targetOwner(req: Request): Promise<{ memberId: string | null }> {
  const query = req.query as Record<string, unknown>
  const body = (req.body ?? {}) as Record<string, unknown>

  for (const value of [query.memberId, body.memberId]) {
    if (typeof value === 'string' && value.trim()) {
      return { memberId: value.trim() }
    }
  }

  return {
    memberId: await findMemberIdForUser(
      req.user?.sub ?? '',
      associationIdFrom(req),
    ),
  }
}

function notificationOwner(req: Request): Promise<{ memberId: string | null }> {
  return notificationsService
    .notificationMemberId(req.params.notificationId ?? '')
    .then((memberId) => ({ memberId }))
}

/**
 * @openapi
 * /api/v1/notifications:
 *   get:
 *     tags: [Notifications]
 *     summary: Bandeja de notificaciones del usuario autenticado
 *     description: |
 *       Devuelve solo las notificaciones del socio vinculado al usuario. Un
 *       administrador con `members.manage` puede consultar otro socio con
 *       `memberId`. Soporta filtro por lectura, tipo y búsqueda de texto.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: filter
 *         schema: { type: string, enum: [all, unread, read], default: all }
 *       - in: query
 *         name: kind
 *         schema: { type: string, maxLength: 50, example: contributions }
 *       - in: query
 *         name: search
 *         schema: { type: string, maxLength: 120 }
 *       - in: query
 *         name: memberId
 *         description: Solo administración (`members.manage`).
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *     responses:
 *       200:
 *         description: Notificaciones paginadas y contador de no leídas
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: array
 *                   items:
 *                     type: object
 *                     properties:
 *                       id: { type: string, format: uuid }
 *                       memberId: { type: string, format: uuid }
 *                       kind: { type: string }
 *                       title: { type: string }
 *                       message: { type: string }
 *                       read: { type: boolean }
 *                       readAt: { type: string, format: date-time, nullable: true }
 *                       createdAt: { type: string, format: date-time }
 *                       relatedEntity:
 *                         type: object
 *                         nullable: true
 *                         properties:
 *                           type: { type: string }
 *                           id: { type: string, format: uuid }
 *                 meta:
 *                   type: object
 *                   properties:
 *                     page: { type: integer }
 *                     limit: { type: integer }
 *                     total: { type: integer }
 *                     totalPages: { type: integer }
 *                     unread: { type: integer }
 *                 traceId: { type: string }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Socio no vinculado o consulta de otro socio }
 *       422: { description: Parámetros inválidos }
 */
notificationsRouter.get(
  '/',
  authenticateJwt,
  requireSelfOrPermission('members.manage', { owner: targetOwner }),
  notificationsController.list,
)

/**
 * @openapi
 * /api/v1/notifications/unread-count:
 *   get:
 *     tags: [Notifications]
 *     summary: Contador de notificaciones no leídas
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: memberId
 *         description: Solo administración (`members.manage`).
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Contador de la campana
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     memberId: { type: string, format: uuid }
 *                     unread: { type: integer }
 *                     count: { type: integer }
 *                 traceId: { type: string }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Socio no vinculado o consulta de otro socio }
 */
notificationsRouter.get(
  '/unread-count',
  authenticateJwt,
  requireSelfOrPermission('members.manage', { owner: targetOwner }),
  notificationsController.unreadCount,
)

/**
 * @openapi
 * /api/v1/notifications/read-all:
 *   post:
 *     tags: [Notifications]
 *     summary: Marcar todas las notificaciones como leídas
 *     description: Idempotente. Opcionalmente limita por `kind` y, para administración, por `memberId`.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               kind: { type: string, maxLength: 50 }
 *               memberId: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Cantidad actualizada y no leídas restantes
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     updated: { type: integer }
 *                     memberId: { type: string, format: uuid }
 *                     unread: { type: integer }
 *                 traceId: { type: string }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Socio no vinculado o consulta de otro socio }
 *       422: { description: Datos inválidos }
 */
notificationsRouter.post(
  '/read-all',
  authenticateJwt,
  requireSelfOrPermission('members.manage', { owner: targetOwner }),
  notificationsController.markAllRead,
)

/**
 * @openapi
 * /api/v1/notifications/{notificationId}/read:
 *   patch:
 *     tags: [Notifications]
 *     summary: Marcar una notificación como leída
 *     description: Idempotente. Un socio solo puede marcar las notificaciones propias.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: notificationId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Notificación marcada como leída
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Notificación de otro socio }
 *       404: { description: Notificación inexistente }
 */
notificationsRouter.patch(
  '/:notificationId/read',
  authenticateJwt,
  requireSelfOrPermission('members.manage', { owner: notificationOwner }),
  notificationsController.markRead,
)
