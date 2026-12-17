import rateLimit from 'express-rate-limit'
import type { Request, Response } from 'express'
import { env } from '../config/env'

function limitReached(req: Request, res: Response): void {
  res.status(429).type('application/problem+json').json({
    type: 'https://api.asocia.local/problems/rate-limit',
    title: 'Demasiadas solicitudes',
    status: 429,
    detail: 'Se superó el límite de solicitudes. Intenta nuevamente más tarde.',
    code: 'RATE_LIMIT_EXCEEDED',
    errors: [],
    traceId: req.traceId,
  })
}

export const apiRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: limitReached,
})

export const authRateLimiter = rateLimit({
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: env.AUTH_RATE_LIMIT_MAX,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: limitReached,
})
