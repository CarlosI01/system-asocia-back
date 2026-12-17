import { z } from 'zod'
import { SavingsDueStatus } from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { moneyToCents, PAYMENT_METHODS } from '../finance/finance.constants'
import { SAVINGS_ACCOUNT_TYPES } from './savings.constants'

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

export const moneyAmountSchema = rawMoneySchema
  .transform((value) => (typeof value === 'number' ? value.toFixed(2) : Number(value).toFixed(2)))
  .refine((value) => moneyToCents(value) > 0, 'El monto debe ser mayor que cero.')
  .refine(
    (value) => moneyToCents(value) <= 99_999_999_999,
    'El monto excede el límite permitido.',
  )

export const createContributionSchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    period: periodKeySchema,
    amount: moneyAmountSchema,
    method: z.enum(PAYMENT_METHODS).default('cash'),
    paidAt: isoDateSchema.optional(),
    externalReference: z.string().trim().max(120).optional(),
    note: z.string().trim().max(1000).optional(),
    confirmed: z.boolean().default(true),
    idempotencyKey: z.string().trim().min(8).max(200).optional(),
  })
  .strict()

export const createSavingsWithdrawalSchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    amount: moneyAmountSchema,
    method: z.enum(PAYMENT_METHODS).default('cash'),
    occurredAt: isoDateSchema.optional(),
    externalReference: z.string().trim().max(120).optional(),
    note: z.string().trim().max(1000).optional(),
    idempotencyKey: z.string().trim().min(8).max(200).optional(),
  })
  .strict()

export const createVoluntaryDepositSchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    amount: moneyAmountSchema,
    method: z.enum(PAYMENT_METHODS).default('cash'),
    occurredAt: isoDateSchema.optional(),
    externalReference: z.string().trim().max(120).optional(),
    note: z.string().trim().max(1000).optional(),
    idempotencyKey: z.string().trim().min(8).max(200).optional(),
  })
  .strict()

export const VOLUNTARY_WITHDRAWAL_TYPES = ['partial', 'closing'] as const
export type VoluntaryWithdrawalType = (typeof VOLUNTARY_WITHDRAWAL_TYPES)[number]

/**
 * Retiro del Fondo Voluntario.
 * - `partial`: retiro ordinario de un socio ACTIVO, hasta el saldo disponible.
 * - `closing`: retiro de cierre/liquidación total por renuncia; exige motivo,
 *   socio activo o retirado, sin saldo bloqueado y por el 100% del disponible.
 */
export const createVoluntaryWithdrawalSchema = createVoluntaryDepositSchema
  .extend({
    method: z.enum(['cash', 'bank_transfer']).default('cash'),
    withdrawalType: z.enum(VOLUNTARY_WITHDRAWAL_TYPES).default('partial'),
  })
  .superRefine((value, ctx) => {
    if (value.method === 'bank_transfer' && !value.externalReference?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['externalReference'],
        message:
          'Ingresa el número de comprobante o referencia bancaria para transferencias.',
      })
    }

    if (
      value.withdrawalType === 'closing' &&
      (!value.note || value.note.trim().length < 3)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['note'],
        message:
          'Indica el motivo del retiro de cierre o liquidación por renuncia.',
      })
    }
  })

export const accountMovementSchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    accountType: z.enum(SAVINGS_ACCOUNT_TYPES),
    direction: z.enum(['deposit', 'withdrawal']),
    amount: moneyAmountSchema,
    method: z.enum(['cash', 'bank_transfer']),
    valueDate: isoDateSchema,
    period: periodKeySchema.optional(),
    externalReference: z.string().trim().max(120).optional(),
    note: z.string().trim().max(1000).optional(),
    withdrawalType: z.enum(VOLUNTARY_WITHDRAWAL_TYPES).optional(),
    idempotencyKey: z.string().trim().min(8).max(200).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (
      value.accountType === 'voluntary_credit_fund' &&
      value.direction === 'withdrawal' &&
      value.withdrawalType === 'closing' &&
      (!value.note || value.note.trim().length < 3)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['note'],
        message:
          'Indica el motivo del retiro de cierre o liquidación por renuncia.',
      })
    }
  })

export const reverseContributionSchema = z
  .object({
    reason: z.string().trim().min(3).max(500),
    reversedAt: isoDateSchema.optional(),
  })
  .strict()

export const listObligationsQuerySchema = z
  .object({
    period: periodKeySchema.optional(),
    status: z.nativeEnum(SavingsDueStatus).optional(),
    memberId: z.string().uuid().optional(),
    search: z.string().trim().max(160).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const statementQuerySchema = z
  .object({
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    type: z.string().trim().min(2).max(40).optional(),
    accountType: z.enum(SAVINGS_ACCOUNT_TYPES).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()
  .refine(
    (value) => !value.from || !value.to || value.from <= value.to,
    'El rango de fechas es inválido: `from` no puede ser posterior a `to`.',
  )

export const memberIdParamSchema = z
  .string()
  .uuid('El identificador del socio debe ser un UUID válido.')

export const receiptIdParamSchema = z
  .string()
  .uuid('El identificador del comprobante debe ser un UUID válido.')

export type CreateContributionInput = z.infer<typeof createContributionSchema>
export type CreateSavingsWithdrawalInput = z.infer<typeof createSavingsWithdrawalSchema>
export type CreateVoluntaryDepositInput = z.infer<typeof createVoluntaryDepositSchema>
export type CreateVoluntaryWithdrawalInput = z.infer<typeof createVoluntaryWithdrawalSchema>
export type AccountMovementInput = z.infer<typeof accountMovementSchema>
export type ReverseContributionInput = z.infer<typeof reverseContributionSchema>
export type ListObligationsQuery = z.infer<typeof listObligationsQuerySchema>
export type StatementQuery = z.infer<typeof statementQuerySchema>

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
