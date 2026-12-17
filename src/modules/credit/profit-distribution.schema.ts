import { z } from 'zod'
import { AppError } from '../../utils/AppError'
import { moneyToCents } from '../finance/finance.constants'

const periodKeySchema = z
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

export const profitDistributionSchema = z
  .object({
    period: periodKeySchema,
    totalAmount: moneyAmountSchema,
    notes: z.string().trim().max(2000).optional(),
    idempotencyKey: z.string().trim().min(8).max(200).optional(),
  })
  .strict()

export const profitDistributionListSchema = z
  .object({
    period: periodKeySchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const profitDistributionIdSchema = z
  .string()
  .uuid('El identificador de la distribución debe ser un UUID válido.')

export type ProfitDistributionInput = z.infer<typeof profitDistributionSchema>
export type ProfitDistributionListQuery = z.infer<typeof profitDistributionListSchema>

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
