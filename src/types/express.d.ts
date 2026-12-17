import type { EffectiveAccess } from '../modules/authorization/authorization.service'
import type { AccessTokenPayload } from '../utils/jwt'

declare global {
  namespace Express {
    interface Request {
      traceId: string
      user?: AccessTokenPayload
      /** Roles y permisos efectivos cargados por el middleware RBAC. */
      authz?: EffectiveAccess
      /** memberId del usuario autenticado; `undefined` = aún no resuelto. */
      memberId?: string | null
    }
  }
}

export {}
