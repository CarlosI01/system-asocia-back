import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requireAnyPermission, requirePermission } from '../../middlewares/requirePermission'
import { validateBody } from '../../middlewares/validateBody'
import { organizationController } from './organization.controller'
import {
  organizationSettingsSchema,
  organizationUpdateSchema,
} from './organization.schema'

const router = Router()

/**
 * @openapi
 * /api/v1/organizations/current:
 *   get:
 *     tags: [Organization]
 *     summary: Datos de la organización actual
 *     description: Devuelve los datos institucionales de la asociación del token.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Organización actual
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     id: { type: string, format: uuid }
 *                     code: { type: string, example: ASOCIA }
 *                     legalName: { type: string }
 *                     displayName: { type: string }
 *                     timezone: { type: string, example: America/Guayaquil }
 *                     currency: { type: string, example: USD }
 *                     status: { type: string, example: active }
 *                     createdAt: { type: string, format: date-time }
 *                 traceId: { type: string }
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: El usuario no tiene una asociación activa
 *   patch:
 *     tags: [Organization]
 *     summary: Actualizar datos institucionales
 *     description: Requiere `members.manage`. Cada cambio se audita en `audit.audit_events`.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               legalName: { type: string, minLength: 3, maxLength: 180 }
 *               displayName: { type: string, minLength: 2, maxLength: 140 }
 *               timezone: { type: string, example: America/Guayaquil }
 *               currency: { type: string, minLength: 3, maxLength: 3, example: USD }
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200:
 *         description: Organización actualizada
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 *       404:
 *         description: Organización inexistente
 *       422:
 *         description: Datos inválidos
 */
router.get('/current', authenticateJwt, organizationController.getCurrent)
router.patch(
  '/current',
  authenticateJwt,
  requirePermission('members.manage'),
  validateBody(organizationUpdateSchema),
  organizationController.updateCurrent,
)

/**
 * @openapi
 * /api/v1/organizations/current/settings:
 *   get:
 *     tags: [Organization]
 *     summary: Configuración general de la organización
 *     description: |
 *       Devuelve la configuración activa de aportaciones, multas y seguridad.
 *       Una sección `null` indica que todavía no se ha configurado; en ese caso
 *       se incluyen valores `defaults` sugeridos.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Configuración actual y valores por defecto
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *   patch:
 *     tags: [Organization]
 *     summary: Actualizar configuración general
 *     description: |
 *       Requiere `members.manage` o `savings.collect` (Tesorero).
 *       Aportaciones, multas y seguridad se guardan en las tablas reales
 *       `savings.contribution_plans`, `governance.fine_policies` y
 *       `auth.security_policies`. El cambio se audita.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               timezone: { type: string, example: America/Guayaquil }
 *               currency: { type: string, example: USD }
 *               contribution:
 *                 type: object
 *                 properties:
 *                   amount: { type: string, example: '25.00' }
 *                   dueDay: { type: integer, minimum: 1, maximum: 28 }
 *                   graceDays: { type: integer, minimum: 0, maximum: 60 }
 *                   refundable: { type: boolean }
 *               fines:
 *                 type: object
 *                 properties:
 *                   enabled: { type: boolean }
 *                   amount: { type: string, example: '5.00' }
 *                   mandatoryMeetingTypes:
 *                     type: array
 *                     items: { type: string }
 *                   justificationDays: { type: integer, minimum: 0, maximum: 60 }
 *                   requiresApproval: { type: boolean }
 *               security:
 *                 type: object
 *                 properties:
 *                   maxFailedLoginAttempts: { type: integer, minimum: 1, maximum: 20 }
 *                   lockoutMinutes: { type: integer, minimum: 1, maximum: 1440 }
 *                   jwtAccessTtlSeconds: { type: integer, minimum: 300, maximum: 86400 }
 *                   refreshAbsoluteDays: { type: integer, minimum: 1, maximum: 365 }
 *                   refreshIdleDays: { type: integer, minimum: 1, maximum: 90 }
 *                   requireStepUpForMoney: { type: boolean }
 *                   allowPasskeys: { type: boolean }
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200:
 *         description: Configuración actualizada
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 *       422:
 *         description: Datos inválidos
 */
router.get('/current/settings', authenticateJwt, organizationController.getSettings)
router.patch(
  '/current/settings',
  authenticateJwt,
  requireAnyPermission('members.manage', 'savings.collect'),
  validateBody(organizationSettingsSchema),
  organizationController.updateSettings,
)

export default router
