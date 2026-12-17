import { z } from 'zod'
import { AppError } from '../../utils/AppError'

export const REPORT_KEYS = [
  'summary',
  'fund-statement',
  'loan-portfolio',
  'contributions',
  'savings-accounts',
  'profit-distributions',
  'receipts',
  'insurance',
  'governance',
] as const

export type ReportKey = (typeof REPORT_KEYS)[number]

export const reportKeyParamSchema = z.enum(REPORT_KEYS)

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

const periodKeySchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'El período debe tener el formato YYYY-MM.')

export const reportQuerySchema = z
  .object({
    period: periodKeySchema.optional(),
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    format: z.enum(['json', 'csv']).default('json'),
  })
  .strict()
  .refine(
    (value) => !(value.from && value.to) || value.from <= value.to,
    'La fecha inicial no puede ser posterior a la fecha final.',
  )

export type ReportQuery = z.infer<typeof reportQuerySchema>

export function parseReportInput<T extends z.ZodTypeAny>(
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
