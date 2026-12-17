import { z } from 'zod'
import { AppError } from '../../utils/AppError'

export const notificationIdParamSchema = z
  .string()
  .uuid('El identificador de la notificación debe ser un UUID válido.')

export const listNotificationsQuerySchema = z
  .object({
    filter: z.enum(['all', 'unread', 'read']).default('all'),
    kind: z.string().trim().min(1).max(50).optional(),
    search: z.string().trim().min(1).max(120).optional(),
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.').optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const readAllNotificationsBodySchema = z
  .object({
    kind: z.string().trim().min(1).max(50).optional(),
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.').optional(),
  })
  .strict()

export const unreadCountQuerySchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.').optional(),
  })
  .strict()

export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>
export type ReadAllNotificationsInput = z.infer<typeof readAllNotificationsBodySchema>
export type UnreadCountQuery = z.infer<typeof unreadCountQuerySchema>

export function parseNotificationsInput<T extends z.ZodTypeAny>(
  schema: T,
  input: unknown,
): z.infer<T> {
  const result = schema.safeParse(input)

  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    }))

    throw new AppError(422, 'VALIDATION_ERROR', 'Los datos enviados no son válidos.', details)
  }

  return result.data
}
