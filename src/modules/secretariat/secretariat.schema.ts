import { z } from 'zod'
import { AppError } from '../../utils/AppError'
import { moneyToCents, PAYMENT_METHODS } from '../finance/finance.constants'

export const SECRETARIAT_ATTENDANCE_STATUSES = [
  'present',
  'present_substitute',
  'justified',
  'unjustified_absent',
] as const
export type SecretariatAttendanceStatus = (typeof SECRETARIAT_ATTENDANCE_STATUSES)[number]

export const SECRETARIAT_MEETING_TYPES = ['ORDINARIA', 'EXTRAORDINARIA'] as const
export type SecretariatMeetingType = (typeof SECRETARIAT_MEETING_TYPES)[number]

export const SECRETARIAT_FINE_ESTADOS = ['PENDIENTE', 'PAGADA', 'EXONERADA', 'TODAS'] as const
export type SecretariatFineEstadoFilter = (typeof SECRETARIAT_FINE_ESTADOS)[number]

const uuidSchema = z.string().uuid('El identificador debe ser un UUID válido.')

const calendarDateSchema = z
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

const timeSchema = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'La hora debe tener el formato HH:mm (24 horas).')

const rawMoneySchema = z.union([
  z.number().finite(),
  z
    .string()
    .trim()
    .regex(/^\d+(\.\d{1,2})?$/, 'El monto debe ser un decimal con hasta dos centavos.'),
])

const nonNegativeMoneySchema = rawMoneySchema
  .transform((value) => (typeof value === 'number' ? value.toFixed(2) : Number(value).toFixed(2)))
  .refine((value) => moneyToCents(value) >= 0, 'El monto no puede ser negativo.')
  .refine(
    (value) => moneyToCents(value) <= 99_999_999_999,
    'El monto excede el límite permitido.',
  )

const positiveMoneySchema = nonNegativeMoneySchema.refine(
  (value) => moneyToCents(value) > 0,
  'El monto debe ser mayor que cero.',
)

const meetingTypeSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(z.enum(SECRETARIAT_MEETING_TYPES))

// ------------------------- Convocatorias / Reuniones -----------------------

const convocationTypeAliasSchema = z
  .string()
  .trim()
  .min(1)
  .max(35)
  .transform((value) => {
    const normalized = value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase()
    return normalized.includes('extra') ? 'EXTRAORDINARIA' : 'ORDINARIA'
  })

const convocationAgendaItemSchema = z
  .string()
  .trim()
  .min(1, 'Cada punto del orden del día debe tener contenido.')
  .max(2000)

const convocationAgendaSchema = z
  .array(convocationAgendaItemSchema)
  .min(1, 'Agrega al menos un punto en el orden del día.')
  .max(80, 'El orden del día admite como máximo 80 puntos.')

const convocationFields = {
  type: convocationTypeAliasSchema.optional(),
  nature: z.string().trim().max(80).optional().nullable(),
  place: z.string().trim().max(250).optional().nullable(),
  address: z.string().trim().max(300).optional().nullable(),
  reference: z.string().trim().max(300).optional().nullable(),
  agendaItems: convocationAgendaSchema.optional(),
  attendanceNote: z.string().trim().max(4000).optional().nullable(),
  issuedCity: z.string().trim().max(120).optional().nullable(),
  issuedDate: calendarDateSchema.optional().nullable(),
  signerName: z.string().trim().max(180).optional().nullable(),
  signerRole: z.string().trim().max(120).optional().nullable(),
  hasSecondSigner: z.boolean().optional(),
  secondSignerName: z.string().trim().max(180).optional().nullable(),
  secondSignerRole: z.string().trim().max(120).optional().nullable(),
}

export const createSecretariatMeetingSchema = z
  .object({
    titulo: z.string().trim().min(3, 'El título debe tener al menos 3 caracteres.').max(180),
    fecha: calendarDateSchema,
    hora: timeSchema,
    tipo: meetingTypeSchema.optional(),
    montoMulta: nonNegativeMoneySchema.optional().nullable(),
    lugar: z.string().trim().max(250).optional().nullable(),
    descripcion: z.string().trim().max(2000).optional().nullable(),
    ...convocationFields,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!value.tipo && !value.type) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['tipo'],
        message: 'Selecciona el tipo de asamblea (Ordinaria o Extraordinaria).',
      })
    }
    if (value.issuedDate && value.issuedDate > value.fecha) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['issuedDate'],
        message: 'La fecha de emisión no puede ser posterior a la fecha de la asamblea.',
      })
    }
    if (value.hasSecondSigner) {
      if (!value.secondSignerName?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['secondSignerName'],
          message: 'Ingresa el nombre del segundo firmante.',
        })
      }
      if (!value.secondSignerRole?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['secondSignerRole'],
          message: 'Ingresa el cargo del segundo firmante.',
        })
      }
    }
  })

export const updateSecretariatMeetingSchema = z
  .object({
    titulo: z.string().trim().min(3).max(180).optional(),
    fecha: calendarDateSchema.optional(),
    hora: timeSchema.optional(),
    tipo: meetingTypeSchema.optional(),
    montoMulta: nonNegativeMoneySchema.optional().nullable(),
    lugar: z.string().trim().max(250).optional().nullable(),
    descripcion: z.string().trim().max(2000).optional().nullable(),
    ...convocationFields,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.issuedDate && value.fecha && value.issuedDate > value.fecha) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['issuedDate'],
        message: 'La fecha de emisión no puede ser posterior a la fecha de la asamblea.',
      })
    }
    if (value.hasSecondSigner) {
      if (!value.secondSignerName?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['secondSignerName'],
          message: 'Ingresa el nombre del segundo firmante.',
        })
      }
      if (!value.secondSignerRole?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['secondSignerRole'],
          message: 'Ingresa el cargo del segundo firmante.',
        })
      }
    }
  })
  .refine((value) => Object.keys(value).length > 0, 'Envía al menos un campo para actualizar.')

// ------------------------------ Asistencia ---------------------------------

export const secretariatAttendanceRecordSchema = z
  .object({
    memberId: uuidSchema,
    status: z.enum(SECRETARIAT_ATTENDANCE_STATUSES),
    substituteMemberId: uuidSchema.optional().nullable(),
    justificationText: z.string().trim().max(2000).optional().nullable(),
    justificationFileId: uuidSchema.optional().nullable(),
    note: z.string().trim().max(1000).optional().nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.status === 'present_substitute') {
      if (!value.substituteMemberId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['substituteMemberId'],
          message: 'Selecciona el socio activo que actúa como sustituto.',
        })
      } else if (value.substituteMemberId === value.memberId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['substituteMemberId'],
          message: 'El sustituto debe ser un socio distinto.',
        })
      }
    } else if (value.substituteMemberId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['substituteMemberId'],
        message: 'Solo aplica sustituto cuando el estado es "Asistió con sustituto".',
      })
    }

    if (
      value.status === 'justified' &&
      (!value.justificationText || value.justificationText.trim().length < 3)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['justificationText'],
        message: 'Registra el motivo u observación del justificativo.',
      })
    }

    if (value.status !== 'justified' && value.justificationFileId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['justificationFileId'],
        message: 'El archivo de respaldo solo aplica cuando el estado es "Justificado".',
      })
    }
  })

export const secretariatAttendanceBulkSchema = z
  .object({
    records: z.array(secretariatAttendanceRecordSchema).min(1).max(2000),
  })
  .strict()
  .refine(
    (value) => new Set(value.records.map((record) => record.memberId)).size === value.records.length,
    'No se puede registrar dos veces al mismo socio en la misma reunión.',
  )

// -------------------------------- Multas -----------------------------------

export const secretariatFinesQuerySchema = z
  .object({
    memberId: uuidSchema.optional(),
    meetingId: uuidSchema.optional(),
    estado: z.enum(SECRETARIAT_FINE_ESTADOS).optional(),
    search: z.string().trim().max(160).optional(),
  })
  .strict()

export const paySecretariatFineSchema = z
  .object({
    monto: positiveMoneySchema.optional(),
    fechaPago: calendarDateSchema,
    metodoPago: z.enum(PAYMENT_METHODS),
    comprobante: z.string().trim().max(120).optional().nullable(),
    comprobanteFileId: uuidSchema.optional().nullable(),
    observacion: z.string().trim().max(1000).optional(),
  })
  .strict()

export const exonerateSecretariatFineSchema = z
  .object({
    motivo: z.string().trim().min(3, 'Registra el motivo de la justificación.').max(2000),
    justificativoArchivoId: uuidSchema.optional().nullable(),
  })
  .strict()

export const memberIdParamSchema = uuidSchema
export const meetingIdParamSchema = uuidSchema
export const fineIdParamSchema = uuidSchema
export const fileIdParamSchema = uuidSchema

export type SecretariatAttendanceBulkInput = z.infer<typeof secretariatAttendanceBulkSchema>
export type CreateSecretariatMeetingInput = z.infer<typeof createSecretariatMeetingSchema>
export type UpdateSecretariatMeetingInput = z.infer<typeof updateSecretariatMeetingSchema>
export type SecretariatFinesQuery = z.infer<typeof secretariatFinesQuerySchema>
export type PaySecretariatFineInput = z.infer<typeof paySecretariatFineSchema>
export type ExonerateSecretariatFineInput = z.infer<typeof exonerateSecretariatFineSchema>

export function parseSecretariatInput<T extends z.ZodTypeAny>(
  schema: T,
  input: unknown,
): z.infer<T> {
  const result = schema.safeParse(input)
  if (!result.success) {
    throw new AppError(
      422,
      'VALIDATION_ERROR',
      'Los datos enviados no son válidos.',
      result.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        message: issue.message,
      })),
    )
  }
  return result.data as z.infer<T>
}
