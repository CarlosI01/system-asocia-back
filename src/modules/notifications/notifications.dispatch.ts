import { AppDataSource } from '../../config/database'
import { MemberNotification } from '../../entities'
import { logger } from '../../config/logger'

export type NotificationInput = {
  memberId: string
  kind: string
  title: string
  message: string
  relatedEntityType?: string | null
  relatedEntityId?: string | null
  /** Evita duplicados exactos para la misma entidad relacionada. */
  dedupe?: boolean
}

/**
 * Crea notificaciones internas para el socio. Son avisos no críticos: si el
 * insert falla, la operación financiera ya confirmada no debe revertirse.
 */
class NotificationsService {
  private repository() {
    return AppDataSource.getRepository(MemberNotification)
  }

  async createForMember(input: NotificationInput): Promise<MemberNotification | null> {
    try {
      if (input.dedupe !== false && input.relatedEntityId) {
        const existing = await this.repository().findOne({
          where: {
            memberId: input.memberId,
            title: input.title,
            relatedEntityId: input.relatedEntityId,
          },
        })
        if (existing) return existing
      }

      return await this.repository().save(
        this.repository().create({
          memberId: input.memberId,
          kind: input.kind,
          title: input.title,
          message: input.message,
          relatedEntityType: input.relatedEntityType ?? null,
          relatedEntityId: input.relatedEntityId ?? null,
          readAt: null,
        }),
      )
    } catch (error) {
      logger.warn(
        { err: error, memberId: input.memberId, title: input.title },
        'No se pudo crear la notificación del socio',
      )
      return null
    }
  }

  async createForMembers(
    memberIds: Array<string | null | undefined>,
    input: Omit<NotificationInput, 'memberId'>,
  ): Promise<void> {
    const unique = [...new Set(memberIds.filter((id): id is string => Boolean(id)))]
    await Promise.all(
      unique.map((memberId) => this.createForMember({ ...input, memberId })),
    )
  }

  async list(memberId: string, page = 1, limit = 20) {
    const [rows, total] = await this.repository().findAndCount({
      where: { memberId },
      order: { createdAt: 'DESC' },
      skip: (page - 1) * limit,
      take: limit,
    })

    return { data: rows, total }
  }
}

export const notificationsService = new NotificationsService()
