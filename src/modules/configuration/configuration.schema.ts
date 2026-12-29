import { z } from 'zod'
import { AppError } from '../../utils/AppError'
import { moneyToCents } from '../finance/finance.constants'

const rawMoneySchema = z.union([
  z.number().finite(),
  z
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,2})?$/, 'El monto debe ser un decimal positivo con hasta dos centavos.'),
])

export const contributionAmountSchema = rawMoneySchema
  .transform((value) => (typeof value === 'number' ? value.toFixed(2) : Number(value).toFixed(2)))
  .refine((value) => moneyToCents(value) > 0, 'El monto debe ser mayor que cero.')
  .refine(
    (value) => moneyToCents(value) <= 99_999_999_999,
    'El monto excede el límite permitido.',
  )

export const nonNegativeAmountSchema = rawMoneySchema
  .transform((value) => (typeof value === 'number' ? value.toFixed(2) : Number(value).toFixed(2)))
  .refine((value) => moneyToCents(value) >= 0, 'El monto no puede ser negativo.')
  .refine(
    (value) => moneyToCents(value) <= 99_999_999_999,
    'El monto excede el límite permitido.',
  )

export const committeeMemberSchema = z
  .object({
    nombre: z.string().trim().max(160),
    cedula: z.string().trim().max(40),
    cargo: z.string().trim().max(120),
  })
  .strict()

export const creditAuthoritiesSchema = z
  .object({
    presidentaNombre: z.string().trim().max(160),
    presidentaCedula: z.string().trim().max(40),
    secretariaNombre: z.string().trim().max(160),
    secretariaCedula: z.string().trim().max(40),
    vocalNombre: z.string().trim().max(160),
    vocalCedula: z.string().trim().max(40),
    gerenteNombre: z.string().trim().max(160),
    gerenteCedula: z.string().trim().max(40),
  })
  .strict()

export const creditInterestRateSchema = z
  .union([
    z.number().finite(),
    z
      .string()
      .trim()
      .regex(
        /^\d{1,3}(\.\d{1,4})?$/,
        'Usa un porcentaje positivo con hasta 4 decimales.',
      ),
  ])
  .transform((value) =>
    (typeof value === 'number' ? value : Number(value)).toFixed(4),
  )
  .refine(
    (value) => Number(value) >= 0 && Number(value) <= 100,
    'La tasa mensual debe estar entre 0% y 100%.',
  )

export const updateConfigurationSchema = z
  .object({
    montoAportacionMensual: contributionAmountSchema.optional(),
    montoAportacionInicial: nonNegativeAmountSchema.optional(),
    initialContributionAmount: nonNegativeAmountSchema.optional(),
    permiteExcepcionMonto: z.boolean().optional(),
    mesCierreAnual: z.coerce.number().int().min(1).max(12).optional(),
    montoMinimoFondoVoluntario: nonNegativeAmountSchema.optional(),
    montoGastoAdministrativo: nonNegativeAmountSchema.optional(),
    montoGastoAdministrativoAhorroMensual: nonNegativeAmountSchema.optional(),
    plazoMinimoRetiroAhorroDias: z.coerce
      .number()
      .int()
      .min(0)
      .max(3650)
      .optional(),
    montoMultaInasistenciaReunion: nonNegativeAmountSchema.optional(),
    periodoVigenciaTasasAnio: z.coerce
      .number()
      .int()
      .min(2000)
      .max(2100)
      .optional(),
    tasaInteresCreditoMensual: creditInterestRateSchema.optional(),
    planillaLuzObligatoria: z.boolean().optional(),
    textoAutorizacionCaja: z
      .string()
      .trim()
      .min(10, 'El texto de autorización debe tener al menos 10 caracteres.')
      .max(2000)
      .optional(),
    textoTerminosCondiciones: z
      .string()
      .trim()
      .min(10, 'El texto de términos y condiciones debe tener al menos 10 caracteres.')
      .max(2000)
      .optional(),
    comiteIntegrantes: z
      .array(committeeMemberSchema)
      .max(4, 'El Comité de Crédito admite hasta 4 integrantes en el PDF oficial.')
      .optional(),
    creditoGastosAdministrativos: nonNegativeAmountSchema.optional(),
    creditoDesgravamen: nonNegativeAmountSchema.optional(),
    creditoAutoridades: creditAuthoritiesSchema.optional(),
    ciudadCredito: z
      .string()
      .trim()
      .min(2, 'La ciudad de la sesión del Comité debe tener al menos 2 caracteres.')
      .max(120)
      .optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.montoAportacionMensual !== undefined ||
      value.montoAportacionInicial !== undefined ||
      value.initialContributionAmount !== undefined ||
      value.permiteExcepcionMonto !== undefined ||
      value.mesCierreAnual !== undefined ||
      value.montoMinimoFondoVoluntario !== undefined ||
      value.montoGastoAdministrativo !== undefined ||
      value.montoGastoAdministrativoAhorroMensual !== undefined ||
      value.plazoMinimoRetiroAhorroDias !== undefined ||
      value.montoMultaInasistenciaReunion !== undefined ||
      value.periodoVigenciaTasasAnio !== undefined ||
      value.tasaInteresCreditoMensual !== undefined ||
      value.planillaLuzObligatoria !== undefined ||
      value.textoAutorizacionCaja !== undefined ||
      value.textoTerminosCondiciones !== undefined ||
      value.comiteIntegrantes !== undefined ||
      value.creditoGastosAdministrativos !== undefined ||
      value.creditoDesgravamen !== undefined ||
      value.creditoAutoridades !== undefined ||
      value.ciudadCredito !== undefined,
    'Debe enviar al menos un campo de configuración.',
  )

export type UpdateConfigurationInput = z.infer<typeof updateConfigurationSchema>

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
