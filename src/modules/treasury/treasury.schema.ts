import { z } from 'zod'
import { AppError } from '../../utils/AppError'
import {
  FUND_CODES,
  moneyToCents,
  PAYMENT_METHODS,
  TREASURY_MOVEMENT_TYPES,
} from '../finance/finance.constants'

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

export const periodKeySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'El período debe tener el formato YYYY-MM.')

const rawMoneySchema = z.union([
  z.number().finite(),
  z
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,2})?$/, 'El monto debe ser un decimal con hasta dos centavos.'),
])

const moneyAmountSchema = rawMoneySchema
  .transform((value) => (typeof value === 'number' ? value.toFixed(2) : Number(value).toFixed(2)))
  .refine((value) => moneyToCents(value) > 0, 'El monto debe ser mayor que cero.')
  .refine(
    (value) => moneyToCents(value) <= 99_999_999_999,
    'El monto excede el límite permitido.',
  )

export const fundCodeSchema = z.enum(FUND_CODES)

export const createTreasuryMovementSchema = z
  .object({
    fund: fundCodeSchema,
    type: z.enum(TREASURY_MOVEMENT_TYPES),
    amount: moneyAmountSchema,
    description: z.string().trim().min(3).max(500),
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.').optional(),
    occurredAt: isoDateSchema.optional(),
    method: z.enum(PAYMENT_METHODS).default('cash'),
    externalReference: z.string().trim().max(120).optional(),
    note: z.string().trim().max(1000).optional(),
    idempotencyKey: z.string().trim().min(8).max(200).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const isMemberMovement = value.type === 'deposit' || value.type === 'withdrawal'

    if (value.memberId && !isMemberMovement) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['memberId'],
        message: 'Los movimientos de ingreso/egreso administrativo no admiten `memberId`.',
      })
    }

    if (value.memberId && value.fund !== 'savings') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['memberId'],
        message: 'Los movimientos por socio solo se permiten en el fondo de ahorro.',
      })
    }
  })

export const fundMovementsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    sourceType: z.string().trim().min(2).max(40).optional(),
  })
  .strict()
  .refine(
    (value) => !value.from || !value.to || value.from <= value.to,
    'El rango de fechas es inválido: `from` no puede ser posterior a `to`.',
  )

export const treasurySummaryQuerySchema = z
  .object({
    period: periodKeySchema.optional(),
  })
  .strict()

export const ledgerQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    fund: fundCodeSchema.optional(),
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    sourceType: z.string().trim().min(2).max(40).optional(),
    memberId: z.string().uuid().optional(),
    accountCode: z.string().trim().min(2).max(40).optional(),
    sort: z.enum(['bookedOn:asc', 'bookedOn:desc']).default('bookedOn:desc'),
  })
  .strict()
  .refine(
    (value) => !value.from || !value.to || value.from <= value.to,
    'El rango de fechas es inválido: `from` no puede ser posterior a `to`.',
  )

export const fundCodeParamSchema = fundCodeSchema
export const ledgerEntryIdParamSchema = z
  .string()
  .uuid('El identificador del asiento debe ser un UUID válido.')

export type CreateTreasuryMovementInput = z.infer<typeof createTreasuryMovementSchema>
export type FundMovementsQuery = z.infer<typeof fundMovementsQuerySchema>
export type TreasurySummaryQuery = z.infer<typeof treasurySummaryQuerySchema>
export type LedgerQuery = z.infer<typeof ledgerQuerySchema>

export function parseInput<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input)

  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    }))

    throw new AppError(422, 'VALIDATION_ERROR', 'Los datos enviados no son válidos.', details)
  }

  return result.data as z.infer<T>
}
