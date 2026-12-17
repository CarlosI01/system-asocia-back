import { AppDataSource } from '../../config/database'
import { asyncHandler } from '../../utils/asyncHandler'

export const healthController = {
  live: asyncHandler(async (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'asocia-api',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    })
  }),

  ready: asyncHandler(async (_req, res) => {
    await AppDataSource.query('SELECT 1')

    res.status(200).json({
      status: 'ready',
      database: 'up',
      timestamp: new Date().toISOString(),
    })
  }),
}
