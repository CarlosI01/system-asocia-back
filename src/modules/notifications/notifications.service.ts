import { IsNull } from 'typeorm'
import { AppDataSource } from '../../config/database'
import { MemberNotification } from '../../entities'
import { AppError } from '../../utils/AppError'
import type {
  ListNotificationsQuery,
  ReadAllNotificationsInput,
} from './notifications.schema'

export type NotificationDto = {
  id: string
  memberId: string
  kind: string
  title: string
  message: string
  read: boolean
  readAt: string | null
  createdAt: string
  relatedEntity: { type: string; id: string } | null
}

function paginationMeta(page: number, limit: number, total: number) {
  return {
    page,
    limit,
    total,
    totalPages: total === 0 ? 0 : Math.ceil(total / limit),
  }
}

function toNotificationDto(notification: MemberNotification): NotificationDto {
  return {
    id: notification.id,
    memberId: notification.memberId,
    kind: notification.kind,
    title: notification.title,
    message: notification.message,
    read: notification.readAt !== null,
    readAt: notification.readAt ? notification.readAt.toISOString() : null,
    createdAt: notification.createdAt.toISOString(),
    relatedEntity:
      notification.relatedEntityType && notification.relatedEntityId
        ? {
            type: notification.relatedEntityType,
            id: notification.relatedEntityId,
          }
        : null,
  }
}

class NotificationsService {
  private notifications() {
    return AppDataSource.getRepository(MemberNotification)
  }

  async list(memberId: string, query: ListNotificationsQuery) {
    const builder = this.notifications()
      .createQueryBuilder('notification')
      .where('notification.memberId = :memberId', { memberId })

    if (query.filter === 'unread') {
      builder.andWhere('notification.readAt IS NULL')
    } else if (query.filter === 'read') {
      builder.andWhere('notification.readAt IS NOT NULL')
    }

    if (query.kind) {
      builder.andWhere('notification.kind = :kind', { kind: query.kind })
    }

    if (query.search) {
      builder.andWhere(
        '(LOWER(notification.title) LIKE :search OR LOWER(notification.message) LIKE :search)',
        { search: `%${query.search.toLowerCase()}%` },
      )
    }

    const [rows, total] = await builder
      .orderBy('notification.createdAt', 'DESC')
      .addOrderBy('notification.id', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount()

    return {
      data: rows.map(toNotificationDto),
      meta: paginationMeta(query.page, query.limit, total),
    }
  }

  async unreadCount(memberId: string): Promise<number> {
    return this.notifications().count({
      where: { memberId, readAt: IsNull() },
    })
  }

  async notificationMemberId(notificationId: string): Promise<string | null> {
    const notification = await this.notifications().findOne({
      where: { id: notificationId },
      select: { id: true, memberId: true },
    })

    return notification?.memberId ?? null
  }

  async markRead(
    notificationId: string,
    actorMemberId: string | null,
    canManage: boolean,
  ): Promise<NotificationDto> {
    const notification = await this.notifications().findOne({
      where: { id: notificationId },
    })

    if (!notification) {
      throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'La notificación no existe.')
    }

    if (!canManage && notification.memberId !== actorMemberId) {
      throw new AppError(403, 'FORBIDDEN', 'No tienes permiso para acceder a esta notificación.')
    }

    // Marcar como leída es idempotente: conserva la primera fecha de lectura.
    if (!notification.readAt) {
      notification.readAt = new Date()
      await this.notifications().save(notification)
    }

    return toNotificationDto(notification)
  }

  async markAllRead(
    memberId: string,
    input: ReadAllNotificationsInput,
  ): Promise<{ updated: number; memberId: string }> {
    const where = {
      memberId,
      readAt: IsNull(),
      ...(input.kind ? { kind: input.kind } : {}),
    }

    const result = await this.notifications().update(where, { readAt: new Date() })

    return {
      updated: result.affected ?? 0,
      memberId,
    }
  }
}

export const notificationsService = new NotificationsService()
