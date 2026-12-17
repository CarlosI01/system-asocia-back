import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requirePermission } from '../../middlewares/requirePermission'
import { validateBody } from '../../middlewares/validateBody'
import { rolesController } from './roles.controller'
import { setMemberRolesSchema } from './roles.schema'

export const rolesRouter = Router()
export const permissionsRouter = Router()
export const memberRolesRouter = Router()

/**
 * @openapi
 * /api/v1/roles:
 *   get:
 *     tags: [Roles]
 *     summary: Catálogo de roles
 *     description: |
 *       Requiere `members.manage`. Devuelve los 9 roles con sus permisos y el
 *       número de usuarios activos asignados en la organización.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Roles con permisos y conteo de usuarios
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 */
rolesRouter.get('/', authenticateJwt, requirePermission('members.manage'), rolesController.list)

/**
 * @openapi
 * /api/v1/permissions:
 *   get:
 *     tags: [Roles]
 *     summary: Catálogo de permisos
 *     description: Requiere `members.manage`. Devuelve los 25 permisos de `auth.permissions`.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Catálogo de permisos
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 */
permissionsRouter.get(
  '/',
  authenticateJwt,
  requirePermission('members.manage'),
  rolesController.listPermissions,
)

/**
 * @openapi
 * /api/v1/members/{memberId}/roles:
 *   get:
 *     tags: [Roles]
 *     summary: Roles de sistema de un socio
 *     description: Requiere `members.manage`.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: memberId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Socio, usuario, roles y permisos efectivos
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 *       404:
 *         description: Socio o usuario inexistente
 *   put:
 *     tags: [Roles]
 *     summary: Reemplazar los roles de un socio
 *     description: |
 *       Requiere `members.manage`. Revoca las asignaciones activas y crea las
 *       nuevas dentro de una transacción. Solo un `admin` puede otorgar o
 *       retirar el rol `admin`; nunca se puede retirar al último administrador.
 *       El cambio se audita en `audit.audit_events`.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: memberId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               roleCodes:
 *                 type: array
 *                 items: { type: string, example: treasurer }
 *               roleIds:
 *                 type: array
 *                 items: { type: string, format: uuid }
 *               reason: { type: string, maxLength: 500 }
 *             description: Enviar exactamente uno de `roleCodes` o `roleIds`.
 *     responses:
 *       200:
 *         description: Roles actualizados
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente o intento de asignar `admin` sin serlo
 *       404:
 *         description: Socio o usuario inexistente
 *       409:
 *         description: Se intenta retirar el último rol `admin`
 *       422:
 *         description: Datos inválidos o rol desconocido
 */
memberRolesRouter.get(
  '/:memberId/roles',
  authenticateJwt,
  requirePermission('members.manage'),
  rolesController.getMemberRoles,
)
memberRolesRouter.put(
  '/:memberId/roles',
  authenticateJwt,
  requirePermission('members.manage'),
  validateBody(setMemberRolesSchema),
  rolesController.setMemberRoles,
)
