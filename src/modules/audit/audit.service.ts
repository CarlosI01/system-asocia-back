import { randomUUID } from 'node:crypto'
import { AppDataSource } from '../../config/database'
import { logger } from '../../config/logger'
import { AuditEvent } from '../../entities'
import { hmacHex, sha256Hex } from '../../utils/crypto'

export type AuditOutcome = 'success' | 'failure' | 'denied'

export type AuditInput = {
  associationId?: string | null
  actorUserId?: string | null
  actorRoles?: string[]
  eventType: string
  entitySchema: string
  entityTable: string
  entityId?: string | null
  before?: Record<string, unknown> | null
  after?: Record<string, unknown> | null
  reason?: string | null
  outcome?: AuditOutcome
  requestId?: string | null
  ipAddress?: string | null
  userAgent?: string | null
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function uuidOrNull(value: string | null | undefined): string | null {
  if (!value) return null
  return UUID_PATTERN.test(value) ? value : null
}

class AuditService {
  async record(input: AuditInput): Promise<void> {
    try {
      const repository = AppDataSource.getRepository(AuditEvent)

      const newValues = input.reason
        ? { ...(input.after ?? {}), reason: input.reason }
        : (input.after ?? null)

      const entry = repository.create({
        associationId: uuidOrNull(input.associationId),
        actorUserId: uuidOrNull(input.actorUserId),
        actorRoleSnapshot: input.actorRoles?.length ? input.actorRoles.join(',') : null,
        eventType: input.eventType,
        entitySchema: input.entitySchema,
        entityTable: input.entityTable,
        entityId: uuidOrNull(input.entityId),
        oldValuesRedacted: input.before ?? null,
        newValuesRedacted: newValues,
        requestId: uuidOrNull(input.requestId) ?? randomUUID(),
        ipHmac: input.ipAddress ? hmacHex(input.ipAddress) : null,
        userAgentHash: input.userAgent ? sha256Hex(input.userAgent) : null,
        outcome: input.outcome ?? 'success',
        occurredAt: new Date(),
      })

      await repository.save(entry)
    } catch (error) {
      // La auditoría no debe tumbar una operación ya confirmada, pero sí debe alertar.
      logger.error({ err: error, eventType: input.eventType }, 'audit_write_failed')
    }
  }
}

export const auditService = new AuditService()
