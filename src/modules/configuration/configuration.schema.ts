import { z } from 'zod'
import { AppError } from '../../utils/AppError'
import { moneyToCents } from '../finance/finance.constants'
import { INITIAL_CONTRIBUTION_INSURANCE_AMOUNT } from '../members/initial-contribution'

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

export const updateConfigurationSchema = z
  .object({
    montoAportacionMensual: contributionAmountSchema.optional(),
    montoAportacionInicial: contributionAmountSchema
      .refine(
        (value) => moneyToCents(value) >= moneyToCents(INITIAL_CONTRIBUTION_INSURANCE_AMOUNT),
        `El monto de Aportación Inicial debe cubrir al menos el Seguro de Desgravamen (USD ${INITIAL_CONTRIBUTION_INSURANCE_AMOUNT}).`,
      )
      .optional(),
    permiteExcepcionMonto: z.boolean().optional(),
    mesCierreAnual: z.coerce.number().int().min(1).max(12).optional(),
    montoMinimoFondoVoluntario: nonNegativeAmountSchema.optional(),
    montoGastoAdministrativo: nonNegativeAmountSchema.optional(),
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
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.montoAportacionMensual !== undefined ||
      value.montoAportacionInicial !== undefined ||
      value.permiteExcepcionMonto !== undefined ||
      value.mesCierreAnual !== undefined ||
      value.montoMinimoFondoVoluntario !== undefined ||
      value.montoGastoAdministrativo !== undefined ||
      value.plazoMinimoRetiroAhorroDias !== undefined ||
      value.montoMultaInasistenciaReunion !== undefined ||
      value.periodoVigenciaTasasAnio !== undefined ||
      value.planillaLuzObligatoria !== undefined ||
      value.textoAutorizacionCaja !== undefined ||
      value.textoTerminosCondiciones !== undefined,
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
