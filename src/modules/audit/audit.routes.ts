import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requireAnyPermission } from '../../middlewares/requirePermission'
import { auditController } from './audit.controller'

export const auditRouter = Router()

/**
 * @openapi
 * /api/v1/audit/events:
 *   get:
 *     tags: [Audit]
 *     summary: Consulta paginada de la auditoría inmutable
 *     description: |
 *       Lee `audit.audit_events` de la asociación del token. Requiere un permiso
 *       administrativo (`reports.view` o `members.manage`); un socio sin estos
 *       permisos recibe `403 FORBIDDEN`. Permite filtrar por acción, entidad,
 *       actor, resultado y rango de fechas.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: eventType
 *         description: Acción exacta, por ejemplo `auth.login` o `savings.contribution_recorded`.
 *         schema: { type: string, maxLength: 80 }
 *       - in: query
 *         name: action
 *         description: Alias de `eventType`.
 *         schema: { type: string, maxLength: 80 }
 *       - in: query
 *         name: entitySchema
 *         schema: { type: string, maxLength: 60, example: auth }
 *       - in: query
 *         name: entityTable
 *         schema: { type: string, maxLength: 100, example: users }
 *       - in: query
 *         name: entityId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: actorUserId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: outcome
 *         schema: { type: string, enum: [success, failure, denied] }
 *       - in: query
 *         name: search
 *         description: Búsqueda parcial en acción, esquema o tabla.
 *         schema: { type: string, maxLength: 120 }
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date, example: '2026-11-01' }
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date, example: '2026-11-30' }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *     responses:
 *       200:
 *         description: Eventos de auditoría paginados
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
 *                       action: { type: string }
 *                       outcome: { type: string }
 *                       entity:
 *                         type: object
 *                         properties:
 *                           schema: { type: string }
 *                           table: { type: string }
 *                           id: { type: string, format: uuid, nullable: true }
 *                       actor:
 *                         type: object
 *                         nullable: true
 *                         properties:
 *                           userId: { type: string, format: uuid }
 *                           name: { type: string, nullable: true }
 *                           email: { type: string, nullable: true }
 *                           roles: { type: array, items: { type: string } }
 *                       actorRoles: { type: array, items: { type: string } }
 *                       reason: { type: string, nullable: true }
 *                       before: { type: object, nullable: true }
 *                       after: { type: object, nullable: true }
 *                       requestId: { type: string, format: uuid, nullable: true }
 *                       occurredAt: { type: string, format: date-time }
 *                 meta:
 *                   type: object
 *                   properties:
 *                     page: { type: integer }
 *                     limit: { type: integer }
 *                     total: { type: integer }
 *                     totalPages: { type: integer }
 *                     filters: { type: object }
 *                 traceId: { type: string }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Permiso administrativo insuficiente (`FORBIDDEN`) }
 *       422: { description: Filtros inválidos }
 */
auditRouter.get(
  '/events',
  authenticateJwt,
  requireAnyPermission('reports.view', 'members.manage'),
  auditController.listEvents,
)
