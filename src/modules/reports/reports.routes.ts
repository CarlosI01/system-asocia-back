import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requireAnyPermission } from '../../middlewares/requirePermission'
import { reportsController } from './reports.controller'

export const reportsRouter = Router()

/**
 * @openapi
 * /api/v1/reports:
 *   get:
 *     tags: [Reports]
 *     summary: Catálogo de reportes disponibles
 *     description: Requiere `reports.view` o `members.manage` (el rol admin es comodín).
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Claves y descripción de los reportes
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
 *                       key: { type: string, example: fund-statement }
 *                       description: { type: string }
 *                 traceId: { type: string }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Permiso insuficiente (`FORBIDDEN`) }
 */
reportsRouter.get(
  '/',
  authenticateJwt,
  requireAnyPermission('reports.view', 'members.manage'),
  reportsController.catalog,
)

/**
 * @openapi
 * /api/v1/reports/{reportKey}:
 *   get:
 *     tags: [Reports]
 *     summary: Reporte consolidado con datos reales de app_dev
 *     description: |
 *       Reportes autoritativos calculados en servidor. `format=json` devuelve los
 *       datos y una tabla normalizada; `format=csv` exporta esa tabla con
 *       `Content-Disposition` y protección contra inyección de fórmulas.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: reportKey
 *         required: true
 *         schema:
 *           type: string
 *           enum: [summary, fund-statement, loan-portfolio, contributions, savings-accounts, profit-distributions, receipts, insurance, governance]
 *       - in: query
 *         name: period
 *         description: Período YYYY-MM. Si se envía, prevalece sobre `from`/`to`.
 *         schema: { type: string, pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$', example: '2026-11' }
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date, example: '2026-11-01' }
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date, example: '2026-11-30' }
 *       - in: query
 *         name: format
 *         schema: { type: string, enum: [json, csv], default: json }
 *     responses:
 *       200:
 *         description: Reporte en JSON o CSV según `format`
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data: { type: object }
 *                 meta:
 *                   type: object
 *                   properties:
 *                     reportKey: { type: string }
 *                     generatedAt: { type: string, format: date-time }
 *                     range:
 *                       type: object
 *                       properties:
 *                         from: { type: string, format: date }
 *                         to: { type: string, format: date }
 *                         period: { type: string, nullable: true }
 *                     organization: { type: object }
 *                 table:
 *                   type: object
 *                   properties:
 *                     columns: { type: array, items: { type: object } }
 *                     rows: { type: array, items: { type: object } }
 *                 traceId: { type: string }
 *           text/csv:
 *             schema: { type: string }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Permiso insuficiente (`FORBIDDEN`) }
 *       404: { description: Reporte desconocido }
 *       422: { description: Rango de fechas inválido }
 */
reportsRouter.get(
  '/:reportKey',
  authenticateJwt,
  requireAnyPermission('reports.view', 'members.manage'),
  reportsController.get,
)
