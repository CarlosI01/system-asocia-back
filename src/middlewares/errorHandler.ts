import type { ErrorRequestHandler } from 'express'
import jwt from 'jsonwebtoken'
import multer from 'multer'
import { QueryFailedError } from 'typeorm'
import { ZodError } from 'zod'
import { env } from '../config/env'
import { logger } from '../config/logger'
import { AppError, type ErrorDetails } from '../utils/AppError'

type NormalizedError = {
  statusCode: number
  code: string
  title: string
  detail: string
  details?: ErrorDetails
}

function normalizeError(error: unknown): NormalizedError {
  if (error instanceof AppError) {
    return {
      statusCode: error.statusCode,
      code: error.code,
      title: 'Error de solicitud',
      detail: error.message,
      details: error.details,
    }
  }

  if (error instanceof ZodError) {
    return {
      statusCode: 422,
      code: 'VALIDATION_ERROR',
      title: 'Datos inválidos',
      detail: 'Los datos enviados no son válidos.',
      details: error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        message: issue.message,
      })),
    }
  }

  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return {
        statusCode: 413,
        code: 'FILE_TOO_LARGE',
        title: 'Archivo demasiado grande',
        detail: 'El archivo no puede superar el tamaño máximo permitido (5 MB).',
      }
    }

    return {
      statusCode: 422,
      code: 'UPLOAD_ERROR',
      title: 'Carga de archivo inválida',
      detail: 'No se pudo procesar el archivo enviado. Verifica el formulario e inténtalo nuevamente.',
    }
  }

  if (error instanceof jwt.TokenExpiredError) {
    return {
      statusCode: 401,
      code: 'TOKEN_EXPIRED',
      title: 'Sesión expirada',
      detail: 'El token de acceso expiró.',
    }
  }

  if (error instanceof jwt.JsonWebTokenError) {
    return {
      statusCode: 401,
      code: 'INVALID_TOKEN',
      title: 'Token inválido',
      detail: 'El token de acceso no es válido.',
    }
  }

  if (error instanceof QueryFailedError) {
    const driverError = error.driverError as { code?: string; detail?: string; constraint?: string }

    if (driverError?.code === '23505') {
      return {
        statusCode: 409,
        code: 'DUPLICATE_RESOURCE',
        title: 'Recurso duplicado',
        detail: 'Ya existe un registro con esos datos.',
      }
    }

    if (driverError?.code === '23503') {
      return {
        statusCode: 409,
        code: 'RELATED_RESOURCE_NOT_FOUND',
        title: 'Referencia inválida',
        detail: 'El recurso relacionado no existe o está en uso.',
      }
    }

    if (driverError?.code === '23514') {
      return {
        statusCode: 422,
        code: 'CONSTRAINT_VIOLATION',
        title: 'Regla de negocio incumplida',
        detail: 'Los datos no cumplen una restricción de la base de datos.',
      }
    }
  }

  if (error instanceof SyntaxError && 'body' in error) {
    return {
      statusCode: 400,
      code: 'INVALID_JSON',
      title: 'JSON inválido',
      detail: 'El cuerpo de la solicitud no contiene JSON válido.',
    }
  }

  return {
    statusCode: 500,
    code: 'INTERNAL_ERROR',
    title: 'Error interno',
    detail: 'Ocurrió un error inesperado. Contacta al administrador.',
  }
}

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) {
    return next(error)
  }

  const normalized = normalizeError(error)

  logger.error(
    {
      err: error,
      traceId: req.traceId,
      method: req.method,
      path: req.originalUrl,
      statusCode: normalized.statusCode,
      code: normalized.code,
    },
    'request_failed',
  )

  res
    .status(normalized.statusCode)
    .type('application/problem+json')
    .json({
      type: `https://api.asocia.local/problems/${normalized.code.toLowerCase().replaceAll('_', '-')}`,
      title: normalized.title,
      status: normalized.statusCode,
      detail: normalized.detail,
      // El frontend (src/lib/auth.ts) lee `message`; lo mantenemos como alias.
      message: Array.isArray(normalized.details) && normalized.details.length > 0
        ? normalized.details
            .map((item) => (typeof item.message === 'string' ? item.message : null))
            .filter((item): item is string => Boolean(item))
        : normalized.detail,
      code: normalized.code,
      errors: normalized.details ?? [],
      traceId: req.traceId,
      ...(env.NODE_ENV === 'development' && normalized.statusCode >= 500
        ? { debug: error instanceof Error ? error.message : String(error) }
        : {}),
    })
}
