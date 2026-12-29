import { z } from 'zod'
import { CreditApplicationStatus, CreditLoanStatus } from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { moneyToCents, PAYMENT_METHODS } from '../finance/finance.constants'
import {
  AMORTIZATION_METHODS,
  PAYMENT_FREQUENCIES,
  PAYMENT_MODALITIES,
  RATE_CONVENTIONS,
  RATE_PERIODS,
} from './credit.constants'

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

const base64DocumentSchema = z
  .object({
    fileName: z.string().trim().min(3).max(255),
    contentType: z.enum([
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
    ]),
    contentBase64: z.string().trim().min(16).max(4_500_000),
  })
  .strict()

export const CREDIT_SIGNED_DOCUMENT_TYPES = [
  'resolucion_firmada',
  'pagare_firmado',
  'acta_firmada',
] as const
export type CreditSignedDocumentType = (typeof CREDIT_SIGNED_DOCUMENT_TYPES)[number]

export const CREDIT_SIGNED_DOCUMENT_LABELS: Record<CreditSignedDocumentType, string> = {
  resolucion_firmada: 'Resolución firmada',
  pagare_firmado: 'Pagaré firmado',
  acta_firmada: 'Acta firmada',
}

const timeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Usa el formato HH:MM (24 horas).')

const rateSchema = z
  .union([
    z.number().finite(),
    z.string().trim().regex(/^\d+(\.\d{1,6})?$/, 'La tasa debe tener hasta seis decimales.'),
  ])
  .transform((value) => Number(value).toFixed(6))
  .refine((value) => Number(value) >= 0 && Number(value) <= 1000, 'La tasa no es válida.')

const ratioSchema = z
  .union([
    z.number().finite(),
    z.string().trim().regex(/^\d+(\.\d{1,6})?$/, 'El factor debe tener hasta seis decimales.'),
  ])
  .transform((value) => Number(value).toFixed(6))
  .refine((value) => Number(value) >= 0 && Number(value) <= 1, 'El factor debe estar entre 0 y 1.')

const multiplierSchema = z
  .union([
    z.number().finite(),
    z.string().trim().regex(/^\d+(\.\d{1,6})?$/, 'El multiplicador debe tener hasta seis decimales.'),
  ])
  .transform((value) => Number(value).toFixed(6))
  .refine((value) => Number(value) > 0, 'El multiplicador debe ser mayor que cero.')

const allowedTermMonthsSchema = z
  .array(z.coerce.number().int().min(1).max(600))
  .max(24)
  .optional()
  .nullable()

const policyObjectSchema = z
  .object({
    code: z.string().trim().min(2).max(40),
    name: z.string().trim().min(3).max(120),
    description: z.string().trim().max(2000).optional(),
    active: z.boolean().default(true),
    effectiveFrom: isoDateSchema.optional(),

    minMembershipMonths: z.coerce.number().int().min(0).max(600).default(6),
    minContributionMonths: z.coerce.number().int().min(0).max(600).default(6),
    contributionLookbackMonths: z.coerce.number().int().min(1).max(120).default(12),
    maxPendingContributionPeriods: z.coerce.number().int().min(0).max(120).default(0),
    maxMissedContributionPeriods: z.coerce.number().int().min(0).max(120).default(2),
    maxActiveLoans: z.coerce.number().int().min(1).max(20).default(1),

    minAmount: moneyAmountSchema,
    maxAmount: z.union([moneyAmountSchema, z.null()]),
    modalidadPago: z.enum(PAYMENT_MODALITIES).default('CAPITAL_MAS_INTERES'),
    minTermMonths: z.coerce.number().int().min(1).max(600),
    maxTermMonths: z.coerce.number().int().min(1).max(600),
    allowedTermMonths: allowedTermMonthsSchema,

    interestRatePercent: rateSchema,
    interestRatePeriod: z.enum(RATE_PERIODS).default('annual'),
    rateConvention: z.enum(RATE_CONVENTIONS).default('nominal'),
    amortizationMethod: z.enum(AMORTIZATION_METHODS).default('french'),
    paymentFrequencyMonths: z.coerce
      .number()
      .int()
      .refine(
        (value) => (PAYMENT_FREQUENCIES as readonly number[]).includes(value),
        'La frecuencia debe ser 1, 2, 3, 6 o 12 meses.',
      )
      .default(1),

    limitBySavings: z.boolean().default(false),
    savingsMultiplier: multiplierSchema.optional().nullable(),
    limitByPaymentCapacity: z.boolean().default(true),
    paymentCapacityRatio: ratioSchema.default('0.300000'),
    limitByHistory: z.boolean().default(false),
    firstCreditLimitRatio: ratioSchema.default('0.750000'),
    lateHistoryLimitRatio: ratioSchema.default('0.500000'),

    requireGuarantor: z.boolean().default(false),
    allowPrepayment: z.boolean().default(true),
    blockIfLoanOverdue: z.boolean().default(true),
    requiresSeparateApproval: z.boolean().default(true),
  })
  .strict()

export const createPolicySchema = policyObjectSchema
  .refine(
    (value) =>
      value.maxAmount === null ||
      moneyToCents(value.maxAmount) >= moneyToCents(value.minAmount),
    {
      message: 'El monto máximo debe ser mayor o igual al mínimo (o quedar vacío para sin límite).',
      path: ['maxAmount'],
    },
  )
  .refine((value) => value.maxTermMonths >= value.minTermMonths, {
    message: 'El plazo máximo debe ser mayor o igual al mínimo.',
    path: ['maxTermMonths'],
  })
  .refine((value) => !value.limitBySavings || Boolean(value.savingsMultiplier), {
    message: 'El límite por ahorro requiere `savingsMultiplier`.',
    path: ['savingsMultiplier'],
  })
  .refine(
    (value) =>
      !value.allowedTermMonths ||
      value.allowedTermMonths.every(
        (term) => term >= value.minTermMonths && term <= value.maxTermMonths,
      ),
    {
      message: 'Los plazos permitidos deben estar dentro del rango mínimo/máximo.',
      path: ['allowedTermMonths'],
    },
  )

export const updatePolicySchema = policyObjectSchema
  .partial()
  .refine(
    (value) =>
      value.minAmount === undefined ||
      value.maxAmount === undefined ||
      value.maxAmount === null ||
      moneyToCents(value.maxAmount) >= moneyToCents(value.minAmount),
    {
      message: 'El monto máximo debe ser mayor o igual al mínimo (o quedar vacío para sin límite).',
      path: ['maxAmount'],
    },
  )
  .refine(
    (value) =>
      value.minTermMonths === undefined ||
      value.maxTermMonths === undefined ||
      value.maxTermMonths >= value.minTermMonths,
    {
      message: 'El plazo máximo debe ser mayor o igual al mínimo.',
      path: ['maxTermMonths'],
    },
  )

export const policyStatusSchema = z
  .object({
    active: z.boolean(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()

export const evaluateEligibilitySchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    policyId: z.string().uuid('El identificador de la política debe ser un UUID válido.'),
    cutoffDate: isoDateSchema.optional(),
    termMonths: z.coerce.number().int().min(1).max(600).optional(),
    amount: moneyAmountSchema.optional(),
    monthlyIncome: nonNegativeMoneySchema.optional(),
    monthlyExpenses: nonNegativeMoneySchema.optional(),
    monthlyDebts: nonNegativeMoneySchema.optional(),
  })
  .strict()

export const createApplicationSchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    policyId: z.string().uuid('El identificador de la política debe ser un UUID válido.'),
    amount: moneyAmountSchema,
    termMonths: z.coerce.number().int().min(1).max(600),
    purpose: z.string().trim().min(3).max(1000),
    monthlyIncome: nonNegativeMoneySchema.optional(),
    monthlyExpenses: nonNegativeMoneySchema.optional(),
    monthlyDebts: nonNegativeMoneySchema.optional(),
    guarantorPersonId: z.string().uuid().optional(),
    documentIds: z.array(z.string().uuid()).max(20).default([]),
    submit: z.boolean().default(false),
    observations: z.string().trim().max(2000).optional(),
  })
  .strict()

export const updateApplicationSchema = z
  .object({
    version: z.coerce.number().int().min(1),
    amount: moneyAmountSchema.optional(),
    termMonths: z.coerce.number().int().min(1).max(600).optional(),
    purpose: z.string().trim().min(3).max(1000).optional(),
    monthlyIncome: nonNegativeMoneySchema.optional(),
    monthlyExpenses: nonNegativeMoneySchema.optional(),
    monthlyDebts: nonNegativeMoneySchema.optional(),
    observations: z.string().trim().max(2000).optional(),
  })
  .strict()

export const requestDocumentsSchema = z
  .object({
    documents: z.array(z.string().trim().min(2).max(80)).min(1).max(20),
    note: z.string().trim().max(1000).optional(),
  })
  .strict()

export const evaluateApplicationSchema = z
  .object({
    note: z.string().trim().max(1000).optional(),
    cutoffDate: isoDateSchema.optional(),
    monthlyIncome: nonNegativeMoneySchema.optional(),
    monthlyExpenses: nonNegativeMoneySchema.optional(),
    monthlyDebts: nonNegativeMoneySchema.optional(),
  })
  .strict()

export const recommendationSchema = z
  .object({
    recommendation: z.enum(['favorable', 'unfavorable']),
    note: z.string().trim().min(3).max(1000),
    recommendedAmount: moneyAmountSchema.optional(),
  })
  .strict()

export const decisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().min(3).max(1000),
    amountApproved: moneyAmountSchema.optional(),
  })
  .strict()

export const disburseSchema = z
  .object({
    disbursementDate: isoDateSchema,
    method: z.enum(PAYMENT_METHODS).default('cash'),
    destinationMasked: z.string().trim().max(100).optional(),
    idempotencyKey: z.string().trim().min(8).max(200).optional(),
  })
  .strict()

export const CREDIT_CHECKLIST_TYPES = [
  'solicitud_credito',
  'cedula',
  'planilla_luz',
] as const
export type CreditChecklistType = (typeof CREDIT_CHECKLIST_TYPES)[number]

/** Documentos de respaldo descargables por Comité/Gerencia/Admin. */
export const applicationSupportDocumentTypeSchema = z.enum(['cedula', 'planilla_luz'])
export type ApplicationSupportDocumentType = z.infer<
  typeof applicationSupportDocumentTypeSchema
>

export const CREDIT_CHECKLIST_LABELS: Record<CreditChecklistType, string> = {
  solicitud_credito: 'Solicitud firmada',
  cedula: 'Copia de cédula',
  planilla_luz: 'Planilla de luz',
}

const windowChecklistDocumentSchema = z
  .object({
    documentType: z.enum(CREDIT_CHECKLIST_TYPES),
    fileName: z.string().trim().min(3).max(255),
    contentType: z.enum(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
    contentBase64: z.string().trim().min(16).max(1_500_000),
  })
  .strict()

/**
 * Recepción de una solicitud física en Ventanilla. Valida el checklist
 * documental completo (Solicitud firmada, Copia de cédula y Planilla de luz en
 * PDF/imagen) y crea la solicitud directamente en estado `recibida_comite`.
 */
export const receiveWindowApplicationSchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    productId: z.string().uuid('El identificador del producto debe ser un UUID válido.'),
    amount: moneyAmountSchema,
    termMonths: z.coerce.number().int().min(1).max(600),
    modalidadPago: z.enum(PAYMENT_MODALITIES),
    purpose: z.string().trim().min(3).max(1000),
    checklist: z.array(windowChecklistDocumentSchema).max(3),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const type of CREDIT_CHECKLIST_TYPES) {
      const count = value.checklist.filter((document) => document.documentType === type).length
      if (count === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['checklist'],
          message: `Falta el documento obligatorio: ${CREDIT_CHECKLIST_LABELS[type]}.`,
        })
      }
      if (count > 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['checklist'],
          message: `El documento ${CREDIT_CHECKLIST_LABELS[type]} está repetido.`,
        })
      }
    }
  })

export const submitOfficialCreditRequestSchema = z
  .object({
    memberId: z.string().uuid('El identificador del socio debe ser un UUID válido.'),
    policyId: z.string().uuid('El identificador de la política debe ser un UUID válido.').optional(),
    productId: z.string().uuid('El identificador del producto debe ser un UUID válido.').optional(),
    tipoCredito: z.string().trim().max(120).optional(),
    amount: moneyAmountSchema,
    termMonths: z.coerce.number().int().min(1).max(600),
    modalidadPago: z.enum(PAYMENT_MODALITIES),
    purpose: z.string().trim().min(3).max(1000),
    observations: z.string().trim().max(2000).optional(),
    /** Renovación obligatoria: archivos nuevos ligados a esta solicitud. */
    cedula: base64DocumentSchema,
    planillaLuz: base64DocumentSchema,
    solicitudCredito: base64DocumentSchema.optional(),
    descripcionPrenda: z.string().trim().max(1000).optional(),
  })
  .strict()

export const committeeVoteSchema = z
  .object({
    nombre: z.string().trim().min(1, 'El nombre del integrante es obligatorio.').max(160),
    cedula: z.string().trim().max(40).optional().default(''),
    cargo: z.string().trim().max(120).optional().default(''),
    voto: z.enum(['A favor', 'En contra', 'Ausente']),
  })
  .strict()

export const committeeReviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    observation: z.string().trim().max(2000).optional().or(z.literal('')),
    amountApproved: moneyAmountSchema.optional(),
    numeroActa: z.string().trim().max(60).optional(),
    ciudad: z.string().trim().max(120).optional(),
    fechaReunion: isoDateSchema.optional(),
    horaInicio: timeSchema.optional(),
    horaFin: timeSchema.optional(),
    gastosAdministrativos: nonNegativeMoneySchema.optional(),
    desgravamen: nonNegativeMoneySchema.optional(),
    descripcionPrenda: z.string().trim().max(1000).optional(),
    votacionComite: z.array(committeeVoteSchema).max(20).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.decision === 'reject') {
      if ((value.observation?.trim().length ?? 0) < 3) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['observation'],
          message: 'Para rechazar en Comité debes registrar el motivo (mínimo 3 caracteres).',
        })
      }
      return
    }

    const requiredText: Array<[keyof typeof value, string, number]> = [
      ['numeroActa', 'Ingresa el número de acta de la sesión.', 1],
      ['ciudad', 'Ingresa la ciudad de la sesión del Comité.', 2],
      ['descripcionPrenda', 'Describe la prenda en garantía (o indica "Sin prenda").', 2],
    ]
    for (const [field, message, min] of requiredText) {
      const current = value[field]
      if (typeof current !== 'string' || current.trim().length < min) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message,
        })
      }
    }
    const requiredFields: Array<[keyof typeof value, string]> = [
      ['fechaReunion', 'Selecciona la fecha de la reunión del Comité.'],
      ['horaInicio', 'Ingresa la hora de inicio de la sesión (HH:MM).'],
      ['horaFin', 'Ingresa la hora de fin de la sesión (HH:MM).'],
      ['gastosAdministrativos', 'Ingresa los gastos administrativos (puede ser 0.00).'],
      ['desgravamen', 'Ingresa el desgravamen (puede ser 0.00).'],
    ]
    for (const [field, message] of requiredFields) {
      if (value[field] === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message,
        })
      }
    }
    if (value.horaInicio && value.horaFin && value.horaFin < value.horaInicio) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['horaFin'],
        message: 'La hora de fin no puede ser anterior a la hora de inicio.',
      })
    }
    const votos = value.votacionComite ?? []
    if (votos.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['votacionComite'],
        message: 'Registra la asistencia y votación de los integrantes del Comité.',
      })
    } else {
      const aFavor = votos.filter((vote) => vote.voto === 'A favor').length
      const enContra = votos.filter((vote) => vote.voto === 'En contra').length
      if (aFavor < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['votacionComite'],
          message:
            'No se alcanza el quórum mínimo: se requiere al menos 1 voto a favor para aprobar en Comité.',
        })
      } else if (aFavor <= enContra) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['votacionComite'],
          message: `No se alcanza la mayoría a favor (${aFavor} a favor · ${enContra} en contra). Se necesitan más votos a favor que en contra para aprobar.`,
        })
      }
    }
  })

export const managementReviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    observation: z.string().trim().max(2000).optional().or(z.literal('')),
    amountApproved: moneyAmountSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.decision === 'reject' && (value.observation?.trim().length ?? 0) < 3) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['observation'],
        message: 'Para rechazar en Gerencia debes registrar el motivo (mínimo 3 caracteres).',
      })
    }
  })

export const registerApplicationDocumentSchema = z
  .object({
    documentType: z.enum(CREDIT_CHECKLIST_TYPES),
    fileName: z.string().trim().min(3).max(255).optional(),
    contentType: z
      .enum(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
      .optional(),
    contentBase64: z.string().trim().min(16).max(1_500_000).optional(),
    reference: z.string().trim().max(160).optional(),
    notes: z.string().trim().max(1000).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasFile = Boolean(value.fileName || value.contentType || value.contentBase64)
    if (hasFile && (!value.fileName || !value.contentType || !value.contentBase64)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['contentBase64'],
        message: 'Para adjuntar un archivo envía fileName, contentType y contentBase64.',
      })
    }
    if (!hasFile && !value.reference?.trim() && !value.notes?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reference'],
        message: 'Adjunta el archivo o registra una referencia/nota del documento.',
      })
    }
  })

/**
 * Subida del PDF o imagen firmada por el Comité de Crédito, el Garante y el
 * Responsable (Socio). Al subirla, la solicitud pasa de `pendiente_firma` a
 * `en_revision_gerencia`.
 */
export const uploadSignedDocumentSchema = z
  .object({
    documentType: z.enum(CREDIT_SIGNED_DOCUMENT_TYPES).default('resolucion_firmada'),
    fileName: z.string().trim().min(3).max(255),
    contentType: z.enum(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
    contentBase64: z.string().trim().min(16).max(8_000_000),
    notes: z.string().trim().max(1000).optional(),
  })
  .strict()

export const committeeDecisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().min(3).max(1000),
    amountApproved: moneyAmountSchema.optional(),
  })
  .strict()

export const presidencyDecisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().min(3).max(1000),
    amountApproved: moneyAmountSchema.optional(),
  })
  .strict()

export const createExtensionRequestSchema = z
  .object({
    reason: z.string().trim().min(5).max(4000),
    requestedDueOn: isoDateSchema.optional(),
    documentReference: z.string().trim().max(160).optional(),
    fileName: z.string().trim().min(3).max(255).optional(),
    contentType: z
      .enum(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
      .optional(),
    contentBase64: z.string().trim().min(16).max(1_500_000).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const hasFile = Boolean(value.fileName || value.contentType || value.contentBase64)
    if (hasFile && (!value.fileName || !value.contentType || !value.contentBase64)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['contentBase64'],
        message: 'Para adjuntar un archivo envía fileName, contentType y contentBase64.',
      })
    }
  })

export const reviewExtensionRequestSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().min(3).max(2000),
  })
  .strict()

export const listExtensionRequestsQuerySchema = z
  .object({
    loanId: z.string().uuid().optional(),
    installmentId: z.string().uuid().optional(),
    status: z.enum(['pendiente', 'aprobada', 'rechazada']).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export { base64DocumentSchema }

export const loanPaymentSchema = z
  .object({
    amount: moneyAmountSchema,
    method: z.enum(PAYMENT_METHODS).default('cash'),
    paidAt: isoDateSchema.optional(),
    externalReference: z.string().trim().max(120).optional(),
    note: z.string().trim().max(1000).optional(),
    idempotencyKey: z.string().trim().min(8).max(200).optional(),
  })
  .strict()

export const accrualSimulationSchema = z
  .object({
    cutoffDate: isoDateSchema,
  })
  .strict()

export const listApplicationsQuerySchema = z
  .object({
    status: z.nativeEnum(CreditApplicationStatus).optional(),
    memberId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const listLoansQuerySchema = z
  .object({
    status: z.nativeEnum(CreditLoanStatus).optional(),
    memberId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const listNominaQuerySchema = z
  .object({
    status: z.enum(['por_cobrar', 'overdue', 'paid', 'all']).default('por_cobrar'),
    loanId: z.string().uuid().optional(),
    memberId: z.string().uuid().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()

export const idParamSchema = z.string().uuid('El identificador debe ser un UUID válido.')

export type CreatePolicyInput = z.infer<typeof createPolicySchema>
export type UpdatePolicyInput = z.infer<typeof updatePolicySchema>
export type PolicyStatusInput = z.infer<typeof policyStatusSchema>
export type EvaluateEligibilityInput = z.infer<typeof evaluateEligibilitySchema>
export type CreateApplicationInput = z.infer<typeof createApplicationSchema>
export type UpdateApplicationInput = z.infer<typeof updateApplicationSchema>
export type RequestDocumentsInput = z.infer<typeof requestDocumentsSchema>
export type EvaluateApplicationInput = z.infer<typeof evaluateApplicationSchema>
export type RecommendationInput = z.infer<typeof recommendationSchema>
export type DecisionInput = z.infer<typeof decisionSchema>
export type DisburseInput = z.infer<typeof disburseSchema>
export type LoanPaymentInput = z.infer<typeof loanPaymentSchema>
export type AccrualSimulationInput = z.infer<typeof accrualSimulationSchema>
export type RegisterApplicationDocumentInput = z.infer<typeof registerApplicationDocumentSchema>
export type UploadSignedDocumentInput = z.infer<typeof uploadSignedDocumentSchema>
export type CommitteeDecisionInput = z.infer<typeof committeeDecisionSchema>
export type PresidencyDecisionInput = z.infer<typeof presidencyDecisionSchema>
export type ReceiveWindowApplicationInput = z.infer<typeof receiveWindowApplicationSchema>
export type SubmitOfficialCreditRequestInput = z.infer<typeof submitOfficialCreditRequestSchema>
export type CommitteeReviewInput = z.infer<typeof committeeReviewSchema>
export type ManagementReviewInput = z.infer<typeof managementReviewSchema>
export type CreateExtensionRequestInput = z.infer<typeof createExtensionRequestSchema>
export type ReviewExtensionRequestInput = z.infer<typeof reviewExtensionRequestSchema>
export type ListExtensionRequestsQuery = z.infer<typeof listExtensionRequestsQuerySchema>
export type ListApplicationsQuery = z.infer<typeof listApplicationsQuerySchema>
export type ListLoansQuery = z.infer<typeof listLoansQuerySchema>
export type ListNominaQuery = z.infer<typeof listNominaQuerySchema>

export function parseCreditInput<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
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
