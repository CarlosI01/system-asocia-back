import type { Request } from 'express'

/** Contexto de auditoría derivado de la petición autenticada. */
export type AuditContext = {
  actorUserId: string | null
  actorRoles: string[]
  requestId: string | null
  ipAddress: string | null
  userAgent: string | null
}

export function auditContextFrom(req: Request): AuditContext {
  return {
    actorUserId: req.user?.sub ?? null,
    actorRoles: req.authz?.roles?.length ? req.authz.roles : (req.user?.roles ?? []),
    requestId: req.traceId ?? null,
    ipAddress: req.ip ?? null,
    userAgent: req.get('user-agent') ?? null,
  }
}
