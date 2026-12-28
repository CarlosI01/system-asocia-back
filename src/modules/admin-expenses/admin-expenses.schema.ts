import { z } from 'zod'
import { moneyToCents } from '../finance/finance.constants'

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

export const createAdminExpenseSchema = z
  .object({
    expenseDate: isoDateSchema,
    concept: z
      .string()
      .trim()
      .min(3, 'Describe el concepto o destino del egreso (mínimo 3 caracteres).')
      .max(300),
    amount: moneyAmountSchema,
    responsible: z
      .string()
      .trim()
      .min(2, 'Indica el responsable del egreso.')
      .max(180),
    note: z.string().trim().max(800).optional().nullable(),
  })
  .strict()

export type CreateAdminExpenseInput = z.infer<typeof createAdminExpenseSchema>
