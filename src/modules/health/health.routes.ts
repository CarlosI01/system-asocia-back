import { Router } from 'express'
import { healthController } from './health.controller'

const router = Router()

/**
 * @openapi
 * /api/v1/health:
 *   get:
 *     tags: [Health]
 *     summary: Liveness probe
 *     security: []
 *     responses:
 *       200:
 *         description: El proceso está vivo
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: ok
 *                 service:
 *                   type: string
 *                   example: asocia-api
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *                 uptimeSeconds:
 *                   type: integer
 */
router.get('/', healthController.live)

/**
 * @openapi
 * /api/v1/health/ready:
 *   get:
 *     tags: [Health]
 *     summary: Readiness probe
 *     description: Verifica que la conexión a PostgreSQL esté disponible.
 *     security: []
 *     responses:
 *       200:
 *         description: Servicio y base de datos disponibles
 *       503:
 *         description: Base de datos no disponible
 */
router.get('/ready', healthController.ready)

export default router
