import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requireAnyPermission } from '../../middlewares/requirePermission'
import { validateBody } from '../../middlewares/validateBody'
import { liquidationsController } from './liquidations.controller'
import { executeLiquidationSchema } from './liquidations.schema'

export const liquidationsRouter = Router()

const READ_PERMISSIONS = [
  'members.manage',
  'members.read',
  'savings.collect',
  'treasury.read',
] as const

const EXECUTE_PERMISSIONS = ['members.manage', 'savings.collect'] as const

/**
 * @openapi
 * /api/v1/liquidations:
 *   get:
 *     tags: [Liquidations]
 *     summary: Historial de liquidaciones de haberes por baja
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Liquidaciones paginadas }
 */
liquidationsRouter.get(
  '/',
  authenticateJwt,
  requireAnyPermission(...READ_PERMISSIONS),
  liquidationsController.list,
)

/**
 * @openapi
 * /api/v1/liquidations/members/{memberId}/preview:
 *   get:
 *     tags: [Liquidations]
 *     summary: Vista previa de la liquidación de haberes y bloqueos
 *     description: |
 *       Bloquea la baja si el socio tiene créditos vigentes con saldo > 0 o
 *       figura como garante de otro crédito activo. Calcula:
 *       Certificados + Ahorros Anuales + Rendimientos - Multas pendientes - Gasto administrativo.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: memberId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Vista previa con bloqueos y desglose }
 */
liquidationsRouter.get(
  '/members/:memberId/preview',
  authenticateJwt,
  requireAnyPermission(...EXECUTE_PERMISSIONS),
  liquidationsController.preview,
)

/**
 * @openapi
 * /api/v1/liquidations/members/{memberId}:
 *   post:
 *     tags: [Liquidations]
 *     summary: Ejecuta la baja y liquidación de haberes del socio
 *     description: |
 *       Genera el acta/comprobante, registra los asientos contables, cierra
 *       las cuentas de ahorro y cambia el estado del socio a `inactivo_liquidado`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: memberId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       201: { description: Liquidación emitida }
 *       409: { description: Baja bloqueada por créditos o garantías }
 *       422: { description: Datos inválidos o falta de liquidez }
 */
liquidationsRouter.post(
  '/members/:memberId',
  authenticateJwt,
  requireAnyPermission(...EXECUTE_PERMISSIONS),
  validateBody(executeLiquidationSchema),
  liquidationsController.execute,
)

liquidationsRouter.get(
  '/:liquidationId',
  authenticateJwt,
  requireAnyPermission(...READ_PERMISSIONS),
  liquidationsController.get,
)
