import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requireAnyPermission } from '../../middlewares/requirePermission'
import { dashboardController } from './dashboard.controller'

const router = Router()

/**
 * @openapi
 * /api/v1/dashboard/summary:
 *   get:
 *     tags: [Dashboard]
 *     summary: Resumen del dashboard
 *     description: |
 *       Indicadores reales consultados desde `app_dev`: padrón, aportaciones del
 *       período, saldos de fondos, cartera de crédito, seguros/reclamos, alertas
 *       y actividad reciente. Requiere un perfil administrativo con alcance.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: period
 *         required: false
 *         schema: { type: string, pattern: '^[0-9]{4}-(0[1-9]|1[0-2])$', example: '2026-11' }
 *         description: Período YYYY-MM. Por defecto, el mes actual.
 *     responses:
 *       200:
 *         description: Resumen del dashboard
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     period: { type: string, example: '2026-11' }
 *                     generatedAt: { type: string, format: date-time }
 *                     organization:
 *                       type: object
 *                       properties:
 *                         id: { type: string, format: uuid }
 *                         code: { type: string }
 *                         displayName: { type: string }
 *                         currency: { type: string }
 *                         timezone: { type: string }
 *                     members:
 *                       type: object
 *                       properties:
 *                         total: { type: integer }
 *                         active: { type: integer }
 *                         warning: { type: integer }
 *                         suspended: { type: integer }
 *                         withdrawn: { type: integer }
 *                         deceased: { type: integer }
 *                         newInPeriod: { type: integer }
 *                     savings:
 *                       type: object
 *                       properties:
 *                         period: { type: string }
 *                         expectedInPeriod: { type: string }
 *                         collectedInPeriod: { type: string }
 *                         pendingInPeriod: { type: string }
 *                         pendingDues: { type: integer }
 *                         overdueDues: { type: integer }
 *                         balance: { type: string }
 *                     funds:
 *                       type: object
 *                       properties:
 *                         totalBalance: { type: string }
 *                         items:
 *                           type: array
 *                           items:
 *                             type: object
 *                             properties:
 *                               id: { type: string, format: uuid }
 *                               code: { type: string }
 *                               name: { type: string }
 *                               kind: { type: string }
 *                               currency: { type: string }
 *                               restricted: { type: boolean }
 *                               active: { type: boolean }
 *                               balance: { type: string }
 *                     credit:
 *                       type: object
 *                       description: Totales de préstamos, aplicaciones y cuotas vencidas.
 *                     insurance:
 *                       type: object
 *                       description: Coberturas, programas y reclamos.
 *                     alerts:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           code: { type: string }
 *                           severity: { type: string, enum: [warning, critical] }
 *                           count: { type: integer }
 *                           message: { type: string }
 *                     recentActivity:
 *                       type: array
 *                       items:
 *                         type: object
 *                         properties:
 *                           type: { type: string, enum: [audit, activity] }
 *                           id: { type: string }
 *                           title: { type: string }
 *                           detail: { type: string, nullable: true }
 *                           status: { type: string }
 *                           occurredAt: { type: string, format: date-time }
 *                 traceId: { type: string }
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Perfil sin alcance administrativo (`FORBIDDEN`)
 *       422:
 *         description: Período inválido
 */
/**
 * @openapi
 * /api/v1/dashboard/inicio:
 *   get:
 *     tags: [Dashboard]
 *     summary: Resumen contable ligero del Panel de Inicio
 *     description: |
 *       Devuelve en un único JSON las cinco métricas agregadas del Inicio
 *       (ahorro neto intocable, gastos administrativos retenidos, fondo
 *       disponible para créditos, total recuperado con intereses e intereses
 *       generados). Los cálculos se ejecutan en PostgreSQL con SUM/COALESCE
 *       en paralelo. Disponible para cualquier usuario autenticado.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Resumen contable del Inicio
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     generatedAt: { type: string, format: date-time }
 *                     soloAhorroIntocable: { type: string, example: '3424.00' }
 *                     gastosAdministrativos: { type: string, example: '1.00' }
 *                     fondoDisponibleCreditos: { type: string, example: '-2631.81' }
 *                     totalConIntereses: { type: string, example: '509.02' }
 *                     soloInteresesGenerados: { type: string, example: '40.83' }
 *                     breakdown:
 *                       type: object
 *                       properties:
 *                         aportesIniciales: { type: string }
 *                         capitalDesembolsado: { type: string }
 *                         capitalRecuperado: { type: string }
 *                         movimientosAhorroMensual: { type: integer }
 *                         pagosCredito: { type: integer }
 *                 traceId: { type: string }
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       404:
 *         description: Organización no encontrada
 */
router.get('/inicio', authenticateJwt, dashboardController.inicio)

router.get(
  '/summary',
  authenticateJwt,
  requireAnyPermission(
    'members.manage',
    'treasury.read',
    'reports.view',
    'loans.read',
    'governance.read',
    'savings.collect',
    'insurance.collect',
    'fines.collect',
  ),
  dashboardController.summary,
)

export default router
