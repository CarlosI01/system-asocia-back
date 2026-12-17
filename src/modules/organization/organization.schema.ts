import { z } from 'zod'

const reasonSchema = z.string().trim().max(500).optional()

const decimalMoney = z
  .union([z.string(), z.number()])
  .transform((value) => String(value).trim())
  .refine(
    (value) => /^\d{1,12}(\.\d{1,2})?$/.test(value),
    'El monto debe ser un decimal positivo con hasta 2 decimales.',
  )
  .transform((value) => {
    const [whole, fraction = ''] = value.split('.')
    return `${whole}.${fraction.padEnd(2, '0')}`
  })

const timezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: value })
      return true
    } catch {
      return false
    }
  }, 'La zona horaria debe ser un identificador IANA válido.')

const currencySchema = z
  .string()
  .trim()
  .length(3, 'La moneda debe tener exactamente 3 letras (ISO 4217).')
  .transform((value) => value.toUpperCase())

const contributionSchema = z
  .object({
    amount: decimalMoney.optional(),
    dueDay: z.coerce.number().int().min(1).max(28).optional(),
    graceDays: z.coerce.number().int().min(0).max(60).optional(),
    refundable: z.boolean().optional(),
  })
  .strict()

const finesSchema = z
  .object({
    enabled: z.boolean().optional(),
    amount: decimalMoney.optional(),
    mandatoryMeetingTypes: z
      .array(z.string().trim().min(1).max(35))
      .min(1)
      .max(20)
      .optional(),
    justificationDays: z.coerce.number().int().min(0).max(60).optional(),
    requiresApproval: z.boolean().optional(),
  })
  .strict()

const securitySchema = z
  .object({
    maxFailedLoginAttempts: z.coerce.number().int().min(1).max(20).optional(),
    lockoutMinutes: z.coerce.number().int().min(1).max(1440).optional(),
    jwtAccessTtlSeconds: z.coerce.number().int().min(300).max(86400).optional(),
    refreshAbsoluteDays: z.coerce.number().int().min(1).max(365).optional(),
    refreshIdleDays: z.coerce.number().int().min(1).max(90).optional(),
    requireStepUpForMoney: z.boolean().optional(),
    allowPasskeys: z.boolean().optional(),
  })
  .strict()

export const organizationUpdateSchema = z
  .object({
    legalName: z.string().trim().min(3).max(180).optional(),
    displayName: z.string().trim().min(2).max(140).optional(),
    timezone: timezoneSchema.optional(),
    currency: currencySchema.optional(),
    reason: reasonSchema,
  })
  .strict()
  .refine(
    (data) => Object.keys(data).some((key) => key !== 'reason'),
    'Debe enviar al menos un campo editable de la organización.',
  )

export const organizationSettingsSchema = z
  .object({
    timezone: timezoneSchema.optional(),
    currency: currencySchema.optional(),
    contribution: contributionSchema.optional(),
    fines: finesSchema.optional(),
    security: securitySchema.optional(),
    reason: reasonSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    const sections = ['timezone', 'currency', 'contribution', 'fines', 'security'] as const

    if (!sections.some((section) => data[section] !== undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: 'Debe enviar al menos una sección o campo de configuración.',
      })
    }

    for (const section of ['contribution', 'fines', 'security'] as const) {
      const value = data[section]
      if (value && Object.keys(value).length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [section],
          message: `La sección "${section}" no puede estar vacía.`,
        })
      }
    }
  })

export type OrganizationUpdateInput = z.infer<typeof organizationUpdateSchema>
export type OrganizationSettingsInput = z.infer<typeof organizationSettingsSchema>
