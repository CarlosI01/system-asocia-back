import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requireAnyPermission } from '../../middlewares/requirePermission'
import { configurationController } from './configuration.controller'

export const configurationRouter = Router()

/**
 * @openapi
 * /api/v1/configuration:
 *   get:
 *     tags: [Configuration]
 *     summary: Configuración operativa de la asociación
 *     description: |
 *       Devuelve la cuota fija de aportación, si se permiten montos de
 *       excepción y el mes de cierre anual para retiros de ahorro.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200: { description: Configuración actual }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *   put:
 *     tags: [Configuration]
 *     summary: Actualizar la configuración operativa
 *     description: |
 *       Requiere `members.manage` o `savings.collect`. El monto debe ser
 *       estrictamente positivo. Al cambiar la cuota se actualiza también el
 *       plan de aportación activo para las obligaciones futuras.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200: { description: Configuración actualizada }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Permiso insuficiente }
 *       422: { description: Datos inválidos }
 */
configurationRouter.get('/', authenticateJwt, configurationController.get)
configurationRouter.put(
  '/',
  authenticateJwt,
  requireAnyPermission('members.manage', 'savings.collect', 'governance.manage'),
  configurationController.update,
)
configurationRouter.patch(
  '/',
  authenticateJwt,
  requireAnyPermission('members.manage', 'savings.collect', 'governance.manage'),
  configurationController.update,
)

configurationRouter.get(
  '/committee-members',
  authenticateJwt,
  configurationController.listCommitteeMembers,
)
configurationRouter.post(
  '/committee-members',
  authenticateJwt,
  requireAnyPermission('members.manage', 'savings.collect', 'governance.manage'),
  configurationController.createCommitteeMember,
)
configurationRouter.patch(
  '/committee-members/:index',
  authenticateJwt,
  requireAnyPermission('members.manage', 'savings.collect', 'governance.manage'),
  configurationController.updateCommitteeMember,
)
configurationRouter.delete(
  '/committee-members/:index',
  authenticateJwt,
  requireAnyPermission('members.manage', 'savings.collect', 'governance.manage'),
  configurationController.deleteCommitteeMember,
)
