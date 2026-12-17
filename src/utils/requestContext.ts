import type { Request } from 'express'
import { AppError } from './AppError'

/**
 * Obtiene la asociación activa desde el token/contexto RBAC.
 * Nunca se acepta `associationId` desde el body o query del cliente.
 */
export function associationIdFrom(req: Request): string {
  const associationId = req.authz?.associationId ?? req.user?.aid

  if (!associationId) {
    throw new AppError(
      403,
      'ASSOCIATION_REQUIRED',
      'El usuario no tiene una asociación activa asociada a la sesión.',
    )
  }

  return associationId
}
