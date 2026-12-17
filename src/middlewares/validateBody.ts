import type { RequestHandler } from 'express'
import type { ZodTypeAny } from 'zod'
import { AppError } from '../utils/AppError'

export function validateBody(schema: ZodTypeAny): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body)

    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        message: issue.message,
      }))

      return next(
        new AppError(422, 'VALIDATION_ERROR', 'Los datos enviados no son válidos.', details),
      )
    }

    req.body = result.data
    next()
  }
}
