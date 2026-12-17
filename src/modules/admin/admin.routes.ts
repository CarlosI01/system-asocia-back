import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requirePermission } from '../../middlewares/requirePermission'
import { requireSelfOrPermission } from '../../middlewares/requireSelfOrPermission'
import { asyncHandler } from '../../utils/asyncHandler'

const router = Router()

/**
 * @openapi
 * /api/v1/admin/access-check:
 *   get:
 *     tags: [Admin]
 *     summary: Diagnóstico de RBAC
 *     description: |
 *       Requiere `treasury.read`. El rol `admin` pasa por comodín, aunque el
 *       permiso no esté asignado explícitamente en `auth.role_permissions`.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Acceso permitido; devuelve roles y permisos efectivos.
 *       401:
 *         description: Token ausente, inválido o sesión revocada.
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`).
 */
router.get(
  '/access-check',
  authenticateJwt,
  requirePermission('treasury.read'),
  asyncHandler(async (req, res) => {
    res.status(200).json({
      data: {
        userId: req.user?.sub,
        email: req.user?.email,
        roles: req.authz?.roles ?? [],
        permissions: req.authz?.permissions ?? [],
        isAdmin: req.authz?.isAdmin ?? false,
        associationId: req.authz?.associationId ?? null,
      },
      traceId: req.traceId,
    })
  }),
)

/**
 * @openapi
 * /api/v1/admin/members/{memberId}/access-check:
 *   get:
 *     tags: [Admin]
 *     summary: Diagnóstico de autorización por objeto
 *     description: |
 *       Permite el acceso si el socio autenticado es el dueño del `memberId`
 *       o si tiene `members.manage` (o es `admin`).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: memberId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Acceso permitido.
 *       401:
 *         description: Token ausente, inválido o sesión revocada.
 *       403:
 *         description: El recurso no pertenece al socio (`FORBIDDEN`).
 */
router.get(
  '/members/:memberId/access-check',
  authenticateJwt,
  requireSelfOrPermission('members.manage', { memberIdParam: 'memberId' }),
  asyncHandler(async (req, res) => {
    res.status(200).json({
      data: {
        allowed: true,
        userId: req.user?.sub,
        memberId: req.params.memberId,
      },
      traceId: req.traceId,
    })
  }),
)

export default router
