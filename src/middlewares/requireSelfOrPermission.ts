import type { Request, RequestHandler } from 'express'
import type { Permission } from '../config/permissions'
import {
  findMemberIdForUser,
  hasAnyPermission,
} from '../modules/authorization/authorization.service'
import { AppError } from '../utils/AppError'
import { FORBIDDEN_MESSAGE, getRequestAccess } from './requirePermission'

export type ObjectOwnership = {
  userId?: string | null
  memberId?: string | null
}

export type SelfOrPermissionOptions = {
  /** Nombre del parámetro de ruta que contiene el userId propietario. */
  userIdParam?: string
  /** Nombre del campo del body que contiene el userId propietario. */
  userIdBody?: string
  /** Nombre del query param que contiene el userId propietario. */
  userIdQuery?: string
  /** Nombre del parámetro de ruta que contiene el memberId propietario. */
  memberIdParam?: string
  /** Nombre del campo del body que contiene el memberId propietario. */
  memberIdBody?: string
  /** Nombre del query param que contiene el memberId propietario. */
  memberIdQuery?: string
  /**
   * Resolver personalizado cuando el propietario no está en params/body/query
   * (por ejemplo, se obtiene del préstamo o del comprobante).
   */
  owner?: (req: Request) => ObjectOwnership | Promise<ObjectOwnership>
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }

  return null
}

function ownershipFromRequest(
  req: Request,
  options: SelfOrPermissionOptions,
): ObjectOwnership {
  const params = req.params as Record<string, string | undefined>
  const body = (req.body ?? {}) as Record<string, unknown>
  const query = req.query as Record<string, unknown>

  return {
    userId: firstString(
      options.userIdParam ? params[options.userIdParam] : undefined,
      options.userIdBody ? body[options.userIdBody] : undefined,
      options.userIdQuery ? query[options.userIdQuery] : undefined,
    ),
    memberId: firstString(
      options.memberIdParam ? params[options.memberIdParam] : undefined,
      options.memberIdBody ? body[options.memberIdBody] : undefined,
      options.memberIdQuery ? query[options.memberIdQuery] : undefined,
    ),
  }
}

async function currentMemberId(req: Request): Promise<string | null> {
  if (req.memberId !== undefined) return req.memberId

  if (!req.user) {
    throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
  }

  const memberId = await findMemberIdForUser(req.user.sub, req.user.aid ?? null)
  req.memberId = memberId

  return memberId
}

/**
 * Permite el acceso si el usuario tiene el permiso administrativo indicado
 * (o es `admin`) o si el recurso le pertenece por `userId`/`memberId`.
 *
 * Ejemplos:
 *   requireSelfOrPermission('members.manage', { memberIdParam: 'memberId' })
 *   requireSelfOrPermission('loans.read', { owner: (req) => loans.owner(req.params.id) })
 */
export function requireSelfOrPermission(
  permission: Permission | Permission[],
  options: SelfOrPermissionOptions = {},
): RequestHandler {
  const permissions = Array.isArray(permission) ? permission : [permission]

  if (permissions.length === 0) {
    throw new Error('requireSelfOrPermission requiere al menos un permiso.')
  }

  return async (req, _res, next) => {
    try {
      if (!req.user) {
        throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
      }

      const access = await getRequestAccess(req)

      // Acceso administrativo: permiso explícito o rol admin (comodín).
      if (hasAnyPermission(access, permissions)) {
        next()
        return
      }

      const ownership = options.owner
        ? await options.owner(req)
        : ownershipFromRequest(req, options)

      // El recurso pertenece al mismo usuario autenticado.
      if (ownership.userId && ownership.userId === req.user.sub) {
        next()
        return
      }

      // El recurso pertenece al mismo socio vinculado al usuario.
      if (ownership.memberId) {
        const memberId = await currentMemberId(req)
        if (memberId && memberId === ownership.memberId) {
          next()
          return
        }
      }

      throw new AppError(403, 'FORBIDDEN', FORBIDDEN_MESSAGE)
    } catch (error) {
      next(error)
    }
  }
}
