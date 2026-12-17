import type { RequestHandler } from 'express'
import { AppError } from '../utils/AppError'

export const notFound: RequestHandler = (req, _res, next) => {
  next(
    new AppError(
      404,
      'ROUTE_NOT_FOUND',
      `No existe una ruta para ${req.method} ${req.originalUrl}.`,
    ),
  )
}
