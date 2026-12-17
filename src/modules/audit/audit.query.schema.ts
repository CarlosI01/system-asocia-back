import { z } from 'zod'
import { AppError } from '../../utils/AppError'

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha debe tener el formato YYYY-MM-DD.')

export const auditEventsQuerySchema = z
  .object({
    eventType: z.string().trim().min(1).max(80).optional(),
    action: z.string().trim().min(1).max(80).optional(),
    entitySchema: z.string().trim().min(1).max(60).optional(),
    entityTable: z.string().trim().min(1).max(100).optional(),
    entityId: z.string().uuid('El identificador de la entidad debe ser un UUID válido.').optional(),
    actorUserId: z.string().uuid('El actor debe ser un UUID válido.').optional(),
    outcome: z.enum(['success', 'failure', 'denied']).optional(),
    search: z.string().trim().min(1).max(120).optional(),
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    sort: z.enum(['asc', 'desc']).default('desc'),
  })
  .strict()
  .refine(
    (value) => !(value.from && value.to) || value.from <= value.to,
    'La fecha inicial no puede ser posterior a la fecha final.',
  )

export type AuditEventsQuery = z.infer<typeof auditEventsQuerySchema>

export function parseAuditInput<T extends z.ZodTypeAny>(
  schema: T,
  input: unknown,
): z.infer<T> {
  const result = schema.safeParse(input)

  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'query',
      message: issue.message,
    }))

    throw new AppError(422, 'VALIDATION_ERROR', 'Los datos enviados no son válidos.', details)
  }

  return result.data
}
