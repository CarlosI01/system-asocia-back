import { z } from 'zod'
import { InsuranceClaimStatus, InsuranceCoverageStatus } from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { moneyToCents, PAYMENT_METHODS } from '../finance/finance.constants'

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

export const moneyAmountSchema = rawMoneySchema
  .transform((value) => (typeof value === 'number' ? value.toFixed(2) : Number(value).toFixed(2)))
  .refine((value) => moneyToCents(value) > 0, 'El monto debe ser mayor que cero.')
  .refine(
    (value) => moneyToCents(value) <= 99_999_999_999,
    'El monto excede el límite permitido.',
  )

export const nonNegativeMoneySchema = rawMoneySchema
  .transform((value) => (typeof value === 'number' ? value.toFixed(2) : Number(value).toFixed(2)))
  .refine((value) => moneyToCents(value) >= 0, 'El monto no puede ser negativo.')

const premiumAmountSchema = z
  .union([
    z.number().finite(),
    z
      .string()
      .trim()
      .regex(/^\d+(\.\d{1,4})?$/, 'La prima debe tener hasta cuatro decimales.'),
  ])
  .transform((value) => (typeof value === 'number' ? value.toFixed(4) : Number(value).toFixed(4)))
  .refine((value) => Number(value) >= 0, 'La prima no puede ser negativa.')

const allocationPercentSchema = z
  .union([
    z.number().finite(),
    z
      .string()
      .trim()
      .regex(/^\d+(\.\d{1,2})?$/, 'El porcentaje debe tener hasta dos decimales.'),
  ])
  .transform((value) => (typeof value === 'number' ? value.toFixed(2) : Number(value).toFixed(2)))
  .refine((value) => Number(value) > 0, 'El porcentaje debe ser mayor que cero.')
  .refine((value) => Number(value) <= 100, 'El porcentaje no puede superar 100.')

const conditionsSchema = z.record(z.unknown()).default({})

export const createCoverageSchema = z
  .object({
    code: z.string().trim().min(2).max(40),
    name: z.string().trim().min(3).max(140),
    coverageKind: z.string().trim().min(2).max(35).default('life'),
    administratorType: z.string().trim().min(2).max(20).default('internal'),
    insurerName: z.string().trim().max(160).optional().nullable(),
    fundId: z.string().uuid('El fondo debe ser un UUID válido.').optional(),
    active: z.boolean().default(true),

    effectiveFrom: isoDateSchema.optional(),
    effectiveTo: isoDateSchema.optional().nullable(),
    premiumMode: z.string().trim().min(2).max(20).default('one_time'),
    paymentTrigger: z.string().trim().min(2).max(30).default('enrollment'),
    premiumAmountType: z.string().trim().min(2).max(20).default('fixed'),
    premiumAmount: premiumAmountSchema.default('0.00'),
    percentageBase: z.string().trim().max(25).optional().nullable(),
    fixedDeathBenefit: nonNegativeMoneySchema.optional().nullable(),
    coverageDurationMonths: z.coerce.number().int().min(1).max(600).optional().nullable(),
    debtReliefEnabled: z.boolean().default(false),
    conditions: conditionsSchema,
  })
  .strict()
  .refine(
    (value) => !value.effectiveTo || value.effectiveTo >= (value.effectiveFrom ?? '0000-00-00'),
    { message: 'La fecha final no puede ser anterior a la inicial.', path: ['effectiveTo'] },
  )

export const updateCoverageSchema = z
  .object({
    name: z.string().trim().min(3).max(140).optional(),
    coverageKind: z.string().trim().min(2).max(35).optional(),
    administratorType: z.string().trim().min(2).max(20).optional(),
    insurerName: z.string().trim().max(160).optional().nullable(),
    active: z.boolean().optional(),
    effectiveFrom: isoDateSchema.optional(),
    effectiveTo: isoDateSchema.optional().nullable(),
    premiumMode: z.string().trim().min(2).max(20).optional(),
    paymentTrigger: z.string().trim().min(2).max(30).optional(),
    premiumAmountType: z.string().trim().min(2).max(20).optional(),
    premiumAmount: premiumAmountSchema.optional(),
    percentageBase: z.string().trim().max(25).optional().nullable(),
    fixedDeathBenefit: nonNegativeMoneySchema.optional().nullable(),
    coverageDurationMonths: z.coerce.number().int().min(1).max(600).optional().nullable(),
    debtReliefEnabled: z.boolean().optional(),
    conditions: z.record(z.unknown()).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Envía al menos un campo para actualizar.')

export const coverageStatusSchema = z
  .object({
    active: z.boolean(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()

export const putPolicySchema = z.intersection(
  z.object({ programId: z.string().uuid('El identificador del plan debe ser un UUID válido.') }),
  updateCoverageSchema,
)

export const listInitialPaymentsQuerySchema = z
  .object({
    memberId: z.string().uuid().optional(),
    coverageId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const createPolicySchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    programVersionId: z.string().uuid('La versión del plan debe ser un UUID válido.'),
    relatedLoanId: z.string().uuid('El préstamo debe ser un UUID válido.').optional().nullable(),
    startsOn: isoDateSchema.optional(),
    endsOn: isoDateSchema.optional().nullable(),
    status: z
      .enum([InsuranceCoverageStatus.PENDING, InsuranceCoverageStatus.ACTIVE])
      .default(InsuranceCoverageStatus.ACTIVE),
  })
  .strict()
  .refine((value) => !value.endsOn || value.endsOn >= (value.startsOn ?? '0000-00-00'), {
    message: 'La fecha final no puede ser anterior a la inicial.',
    path: ['endsOn'],
  })

export const policyStatusSchema = z
  .object({
    status: z.nativeEnum(InsuranceCoverageStatus),
    reason: z.string().trim().min(3).max(500),
  })
  .strict()

export const listCoveragesQuerySchema = z
  .object({
    active: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => (value === undefined ? undefined : value === 'true')),
    includeVersions: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
  })
  .strict()

export const listPoliciesQuerySchema = z
  .object({
    status: z.nativeEnum(InsuranceCoverageStatus).optional(),
    memberId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

const personNamesSchema = z
  .object({
    name: z.string().trim().min(3).max(280).optional(),
    givenNames: z.string().trim().min(1).max(140).optional(),
    familyNames: z.string().trim().min(1).max(140).optional(),
    identityType: z.string().trim().max(24).optional().nullable(),
    identityNumber: z.string().trim().min(4).max(40).optional().nullable(),
    birthDate: isoDateSchema.optional().nullable(),
  })
  .strict()

export const createBeneficiarySchema = personNamesSchema
  .extend({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    relationship: z.string().trim().min(2).max(40),
    allocationPercent: allocationPercentSchema.optional(),
    validFrom: isoDateSchema.optional(),
  })
  .strict()
  .refine(
    (value) => Boolean(value.name) || Boolean(value.givenNames && value.familyNames),
    {
      message: 'Indica `name` o el par `givenNames`/`familyNames` del beneficiario.',
      path: ['name'],
    },
  )

export const updateBeneficiarySchema = personNamesSchema
  .extend({
    relationship: z.string().trim().min(2).max(40).optional(),
    allocationPercent: allocationPercentSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Envía al menos un campo para actualizar.')

export const listBeneficiariesQuerySchema = z
  .object({
    memberId: z.string().uuid().optional(),
    includeInactive: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => value === 'true'),
  })
  .strict()

export const createClaimSchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    coverageId: z.string().uuid('La póliza debe ser un UUID válido.'),
    claimType: z.string().trim().min(2).max(30),
    occurredOn: isoDateSchema,
    reportedOn: isoDateSchema.optional(),
    requestedAmount: moneyAmountSchema,
    reason: z.string().trim().min(3).max(2000),
    beneficiaryId: z.string().uuid('El beneficiario debe ser un UUID válido.').optional().nullable(),
    documentIds: z.array(z.string().uuid()).max(20).default([]),
  })
  .strict()

export const evaluateClaimSchema = z
  .object({
    toStatus: z
      .enum([
        InsuranceClaimStatus.VERIFYING,
        InsuranceClaimStatus.EVALUATING,
        InsuranceClaimStatus.APPROVED,
      ])
      .optional(),
    note: z.string().trim().max(2000).optional(),
    approvedAmount: moneyAmountSchema.optional(),
  })
  .strict()

export const approveClaimSchema = z
  .object({
    approvedAmount: moneyAmountSchema,
    note: z.string().trim().max(2000).optional(),
  })
  .strict()

export const rejectClaimSchema = z
  .object({
    reason: z.string().trim().min(3).max(2000),
  })
  .strict()

export const deliverClaimSchema = z
  .object({
    paidAt: isoDateSchema.optional(),
    method: z.enum(PAYMENT_METHODS).default('cash'),
    beneficiaryId: z.string().uuid('El beneficiario debe ser un UUID válido.').optional().nullable(),
    destinationMasked: z.string().trim().max(100).optional(),
    note: z.string().trim().max(1000).optional(),
    idempotencyKey: z.string().trim().min(8).max(200).optional(),
  })
  .strict()

export const listClaimsQuerySchema = z
  .object({
    status: z.nativeEnum(InsuranceClaimStatus).optional(),
    memberId: z.string().uuid().optional(),
    coverageId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const idParamSchema = z.string().uuid('El identificador debe ser un UUID válido.')

export type CreateCoverageInput = z.infer<typeof createCoverageSchema>
export type UpdateCoverageInput = z.infer<typeof updateCoverageSchema>
export type CoverageStatusInput = z.infer<typeof coverageStatusSchema>
export type ListCoveragesQuery = z.infer<typeof listCoveragesQuerySchema>
export type PutPolicyInput = z.infer<typeof putPolicySchema>
export type CreatePolicyInput = z.infer<typeof createPolicySchema>
export type PolicyStatusInput = z.infer<typeof policyStatusSchema>
export type ListPoliciesQuery = z.infer<typeof listPoliciesQuerySchema>
export type ListInitialPaymentsQuery = z.infer<typeof listInitialPaymentsQuerySchema>
export type CreateBeneficiaryInput = z.infer<typeof createBeneficiarySchema>
export type UpdateBeneficiaryInput = z.infer<typeof updateBeneficiarySchema>
export type ListBeneficiariesQuery = z.infer<typeof listBeneficiariesQuerySchema>
export type CreateClaimInput = z.infer<typeof createClaimSchema>
export type EvaluateClaimInput = z.infer<typeof evaluateClaimSchema>
export type ApproveClaimInput = z.infer<typeof approveClaimSchema>
export type RejectClaimInput = z.infer<typeof rejectClaimSchema>
export type DeliverClaimInput = z.infer<typeof deliverClaimSchema>
export type ListClaimsQuery = z.infer<typeof listClaimsQuerySchema>

export function parseInsuranceInput<T extends z.ZodTypeAny>(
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

  return result.data as z.infer<T>
}
