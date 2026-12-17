import type { Request, RequestHandler } from 'express'
import type { Permission } from '../config/permissions'
import {
  hasAllPermissions,
  hasAnyPermission,
  loadEffectiveAccess,
  type EffectiveAccess,
} from '../modules/authorization/authorization.service'
import { AppError } from '../utils/AppError'

export const FORBIDDEN_MESSAGE = 'No tienes permiso para realizar esta acción.'

/**
 * Carga (y cachea en la request) roles y permisos efectivos desde la BD.
 * No confía en los roles/permisos que vengan en el token o en el cliente.
 */
export async function getRequestAccess(req: Request): Promise<EffectiveAccess> {
  if (req.authz) return req.authz

  if (!req.user) {
    throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
  }

  const access = await loadEffectiveAccess(req.user.sub, req.user.aid ?? null)
  req.authz = access

  return access
}

/**
 * Exige TODOS los permisos indicados. El rol `admin` pasa siempre.
 * Debe usarse después de `authenticateJwt`.
 */
export function requirePermission(...permissions: Permission[]): RequestHandler {
  if (permissions.length === 0) {
    throw new Error('requirePermission requiere al menos un permiso.')
  }

  return async (req, _res, next) => {
    try {
      const access = await getRequestAccess(req)

      if (!hasAllPermissions(access, permissions)) {
        throw new AppError(403, 'FORBIDDEN', FORBIDDEN_MESSAGE)
      }

      next()
    } catch (error) {
      next(error)
    }
  }
}

/**
 * Exige AL MENOS UNO de los permisos indicados. El rol `admin` pasa siempre.
 * Útil para endpoints accesibles por varios roles (p. ej. lectura de préstamos).
 */
export function requireAnyPermission(...permissions: Permission[]): RequestHandler {
  if (permissions.length === 0) {
    throw new Error('requireAnyPermission requiere al menos un permiso.')
  }

  return async (req, _res, next) => {
    try {
      const access = await getRequestAccess(req)

      if (!hasAnyPermission(access, permissions)) {
        throw new AppError(403, 'FORBIDDEN', FORBIDDEN_MESSAGE)
      }

      next()
    } catch (error) {
      next(error)
    }
  }
}
