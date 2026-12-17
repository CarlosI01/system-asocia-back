import type { Request } from 'express'
import { asyncHandler } from '../../utils/asyncHandler'
import { AppError } from '../../utils/AppError'
import { associationIdFrom } from '../../utils/requestContext'
import {
  findMemberIdForUser,
  hasPermission,
} from '../authorization/authorization.service'
import {
  listNotificationsQuerySchema,
  notificationIdParamSchema,
  parseNotificationsInput,
  readAllNotificationsBodySchema,
  unreadCountQuerySchema,
} from './notifications.schema'
import { notificationsService } from './notifications.service'

async function currentMemberId(req: Request): Promise<string | null> {
  if (req.memberId !== undefined) return req.memberId

  if (!req.user) {
    throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
  }

  const memberId = await findMemberIdForUser(req.user.sub, associationIdFrom(req))
  req.memberId = memberId

  return memberId
}

function canManageNotifications(req: Request): boolean {
  return Boolean(req.authz && hasPermission(req.authz, 'members.manage'))
}

async function resolvedMemberId(req: Request, requested?: string): Promise<string> {
  const ownMemberId = await currentMemberId(req)

  if (requested) {
    if (!canManageNotifications(req) && requested !== ownMemberId) {
      throw new AppError(403, 'FORBIDDEN', 'No tienes permiso para acceder a otro socio.')
    }

    return requested
  }

  if (!ownMemberId) {
    throw new AppError(
      403,
      'MEMBER_NOT_LINKED',
      'El usuario no tiene un socio vinculado para consultar notificaciones.',
    )
  }

  return ownMemberId
}

export const notificationsController = {
  list: asyncHandler(async (req, res) => {
    const query = parseNotificationsInput(listNotificationsQuerySchema, req.query)
    const memberId = await resolvedMemberId(req, query.memberId)
    const result = await notificationsService.list(memberId, query)
    const unread = await notificationsService.unreadCount(memberId)

    res.status(200).json({
      data: result.data,
      meta: { ...result.meta, unread },
      traceId: req.traceId,
    })
  }),

  unreadCount: asyncHandler(async (req, res) => {
    const query = parseNotificationsInput(unreadCountQuerySchema, req.query)
    const memberId = await resolvedMemberId(req, query.memberId)
    const unread = await notificationsService.unreadCount(memberId)

    res.status(200).json({
      data: { memberId, unread, count: unread },
      traceId: req.traceId,
    })
  }),

  markRead: asyncHandler(async (req, res) => {
    const notificationId = parseNotificationsInput(
      notificationIdParamSchema,
      req.params.notificationId,
    )
    const actorMemberId = await currentMemberId(req)
    const data = await notificationsService.markRead(
      notificationId,
      actorMemberId,
      canManageNotifications(req),
    )
    const unread = await notificationsService.unreadCount(data.memberId)

    res.status(200).json({
      data,
      meta: { unread },
      traceId: req.traceId,
    })
  }),

  markAllRead: asyncHandler(async (req, res) => {
    const input = parseNotificationsInput(
      readAllNotificationsBodySchema,
      req.body ?? {},
    )
    const memberId = await resolvedMemberId(req, input.memberId)
    const data = await notificationsService.markAllRead(memberId, input)
    const unread = await notificationsService.unreadCount(memberId)

    res.status(200).json({
      data: { ...data, unread },
      traceId: req.traceId,
    })
  }),
}
