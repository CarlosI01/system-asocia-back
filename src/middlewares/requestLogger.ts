import { randomUUID } from 'node:crypto'
import type { RequestHandler } from 'express'
import { logger } from '../config/logger'

export const requestLogger: RequestHandler = (req, res, next) => {
  req.traceId = req.header('x-request-id')?.trim() || randomUUID()
  res.setHeader('x-request-id', req.traceId)

  const startedAt = process.hrtime.bigint()

  res.on('finish', () => {
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000

    logger.info(
      {
        traceId: req.traceId,
        method: req.method,
        path: req.originalUrl,
        statusCode: res.statusCode,
        durationMs: Number(elapsedMs.toFixed(2)),
        ip: req.ip,
      },
      'http_request',
    )
  })

  next()
}
