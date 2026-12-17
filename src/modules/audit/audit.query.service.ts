import { AppDataSource } from '../../config/database'
import { AuditEvent } from '../../entities'
import type { AuditEventsQuery } from './audit.query.schema'

type AuditActorDto = {
  userId: string
  name: string | null
  email: string | null
  roles: string[]
}

type AuditEventDto = {
  id: string
  action: string
  outcome: string
  entity: {
    schema: string
    table: string
    id: string | null
  }
  actor: AuditActorDto | null
  actorRoles: string[]
  reason: string | null
  before: unknown | null
  after: unknown | null
  requestId: string | null
  occurredAt: string
}

function nextDay(value: string): string {
  const date = new Date(`${value}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}

function reasonFrom(values: unknown): string | null {
  if (!values || typeof values !== 'object') return null

  const reason = (values as Record<string, unknown>).reason
  return typeof reason === 'string' ? reason : null
}

function actorName(event: AuditEvent): string | null {
  const person = event.actorUser?.person
  if (!person) return null
  return `${person.givenNames} ${person.familyNames}`.trim() || null
}

function toDto(event: AuditEvent): AuditEventDto {
  const actorRoles = event.actorRoleSnapshot
    ? event.actorRoleSnapshot.split(',').map((role) => role.trim()).filter(Boolean)
    : []

  return {
    id: event.id,
    action: event.eventType,
    outcome: event.outcome,
    entity: {
      schema: event.entitySchema,
      table: event.entityTable,
      id: event.entityId,
    },
    actor: event.actorUser
      ? {
          userId: event.actorUser.id,
          name: actorName(event),
          email: event.actorUser.emailNormalized,
          roles: actorRoles,
        }
      : null,
    actorRoles,
    reason: reasonFrom(event.newValuesRedacted),
    before: event.oldValuesRedacted,
    after: event.newValuesRedacted,
    requestId: event.requestId,
    occurredAt: event.occurredAt.toISOString(),
  }
}

class AuditQueryService {
  async list(associationId: string, query: AuditEventsQuery) {
    const builder = AppDataSource.getRepository(AuditEvent)
      .createQueryBuilder('event')
      .leftJoinAndSelect('event.actorUser', 'actor')
      .leftJoinAndSelect('actor.person', 'person')
      .where('event.associationId = :associationId', { associationId })

    const action = query.eventType ?? query.action
    if (action) {
      builder.andWhere('event.eventType = :action', { action })
    }

    if (query.entitySchema) {
      builder.andWhere('event.entitySchema = :entitySchema', {
        entitySchema: query.entitySchema,
      })
    }

    if (query.entityTable) {
      builder.andWhere('event.entityTable = :entityTable', {
        entityTable: query.entityTable,
      })
    }

    if (query.entityId) {
      builder.andWhere('event.entityId = :entityId', { entityId: query.entityId })
    }

    if (query.actorUserId) {
      builder.andWhere('event.actorUserId = :actorUserId', {
        actorUserId: query.actorUserId,
      })
    }

    if (query.outcome) {
      builder.andWhere('event.outcome = :outcome', { outcome: query.outcome })
    }

    if (query.search) {
      builder.andWhere(
        '(event.eventType ILIKE :search OR event.entityTable ILIKE :search OR event.entitySchema ILIKE :search)',
        { search: `%${query.search}%` },
      )
    }

    if (query.from) {
      builder.andWhere('event.occurredAt >= :from', {
        from: new Date(`${query.from}T00:00:00.000Z`),
      })
    }

    if (query.to) {
      builder.andWhere('event.occurredAt < :to', {
        to: new Date(`${nextDay(query.to)}T00:00:00.000Z`),
      })
    }

    const [events, total] = await builder
      .orderBy('event.occurredAt', query.sort === 'asc' ? 'ASC' : 'DESC')
      .addOrderBy('event.id', query.sort === 'asc' ? 'ASC' : 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount()

    return {
      data: events.map(toDto),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
        filters: {
          action: action ?? null,
          entitySchema: query.entitySchema ?? null,
          entityTable: query.entityTable ?? null,
          entityId: query.entityId ?? null,
          actorUserId: query.actorUserId ?? null,
          outcome: query.outcome ?? null,
          from: query.from ?? null,
          to: query.to ?? null,
          sort: query.sort,
        },
      },
    }
  }
}

export const auditQueryService = new AuditQueryService()
