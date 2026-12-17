import { z } from 'zod'
import { AppError } from '../../utils/AppError'
import { PAYMENT_METHODS } from '../finance/finance.constants'

const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha debe tener el formato YYYY-MM-DD.')
  .refine((value) => {
    const [year, month, day] = value.split('-').map(Number)
    if (!year || !month || !day) return false
    const date = new Date(Date.UTC(year, month - 1, day))
    return (
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    )
  }, 'La fecha no es válida.')

export const executeLiquidationSchema = z
  .object({
    reason: z.string().trim().min(3).max(1000),
    effectiveOn: isoDateSchema.optional(),
    notes: z.string().trim().max(2000).optional(),
    paymentMethod: z.enum(PAYMENT_METHODS).default('cash'),
    externalReference: z.string().trim().max(120).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      ['bank_transfer', 'bank_deposit', 'check'].includes(value.paymentMethod) &&
      !value.externalReference?.trim()
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['externalReference'],
        message: 'Ingresa la referencia bancaria o número de comprobante para este medio de pago.',
      })
    }
  })

export const listLiquidationsQuerySchema = z
  .object({
    memberId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const liquidationMemberIdSchema = z.string().uuid('El identificador del socio debe ser un UUID válido.')
export const liquidationIdSchema = z.string().uuid('El identificador de la liquidación debe ser un UUID válido.')

export type ExecuteLiquidationInput = z.infer<typeof executeLiquidationSchema>
export type ListLiquidationsQuery = z.infer<typeof listLiquidationsQuerySchema>

export function parseLiquidationInput<T extends z.ZodTypeAny>(
  schema: T,
  input: unknown,
): z.infer<T> {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw new AppError(
      422,
      'VALIDATION_ERROR',
      'Los datos enviados no son válidos.',
      result.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        message: issue.message,
      })),
    )
  }
  return result.data as z.infer<T>
}
