import { z } from 'zod'
import { GovernanceFineStatus, GovernanceMeetingStatus } from '../../entities/enums'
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

const isoDateTimeSchema = z
  .string()
  .trim()
  .min(10, 'La fecha y hora son obligatorias.')
  .refine((value) => !Number.isNaN(Date.parse(value)), 'La fecha y hora no son válidas.')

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

const uuidSchema = z.string().uuid('El identificador debe ser un UUID válido.')

export const ACTIVITY_STATUSES = ['pending', 'in_progress', 'completed', 'cancelled'] as const
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number]

export const ACTIVITY_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export type ActivityPriority = (typeof ACTIVITY_PRIORITIES)[number]

export const ATTENDANCE_STATUSES = ['present', 'absent', 'late', 'justified'] as const
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number]

export const JUSTIFICATION_STATUSES = ['pending', 'approved', 'rejected'] as const
export type JustificationStatus = (typeof JUSTIFICATION_STATUSES)[number]

const activityStatusSchema = z.enum(ACTIVITY_STATUSES)
const activityPrioritySchema = z.enum(ACTIVITY_PRIORITIES)
const attendanceStatusSchema = z.enum(ATTENDANCE_STATUSES)
const justificationStatusSchema = z.enum(JUSTIFICATION_STATUSES)

const agendaSchema = z.array(z.union([z.string().trim().min(1).max(500), z.record(z.unknown())]))

const meetingTypeSchema = z.string().trim().min(2).max(35)

// ------------------------------- Actividades -------------------------------

export const createActivitySchema = z
  .object({
    title: z.string().trim().min(3).max(180),
    description: z.string().trim().max(8000).optional().nullable(),
    detail: z.string().trim().max(8000).optional().nullable(),
    owner: uuidSchema.optional().nullable(),
    ownerMemberId: uuidSchema.optional().nullable(),
    meetingId: uuidSchema.optional().nullable(),
    date: isoDateTimeSchema.optional().nullable(),
    startsAt: isoDateTimeSchema.optional().nullable(),
    dueAt: isoDateTimeSchema.optional().nullable(),
    priority: activityPrioritySchema.default('normal'),
    status: activityStatusSchema.default('pending'),
    assigneeIds: z.array(uuidSchema).max(100).default([]),
    assignees: z.array(uuidSchema).max(100).optional(),
  })
  .strict()

export const updateActivitySchema = z
  .object({
    title: z.string().trim().min(3).max(180).optional(),
    description: z.string().trim().max(8000).optional().nullable(),
    detail: z.string().trim().max(8000).optional().nullable(),
    owner: uuidSchema.optional().nullable(),
    ownerMemberId: uuidSchema.optional().nullable(),
    meetingId: uuidSchema.optional().nullable(),
    date: isoDateTimeSchema.optional().nullable(),
    startsAt: isoDateTimeSchema.optional().nullable(),
    dueAt: isoDateTimeSchema.optional().nullable(),
    priority: activityPrioritySchema.optional(),
    status: activityStatusSchema.optional(),
    assigneeIds: z.array(uuidSchema).max(100).optional(),
    assignees: z.array(uuidSchema).max(100).optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Envía al menos un campo para actualizar.')

export const activityStatusChangeSchema = z
  .object({
    status: activityStatusSchema,
    note: z.string().trim().max(2000).optional(),
  })
  .strict()

export const listActivitiesQuerySchema = z
  .object({
    status: activityStatusSchema.optional(),
    priority: activityPrioritySchema.optional(),
    ownerMemberId: uuidSchema.optional(),
    search: z.string().trim().max(160).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

// -------------------------------- Reuniones --------------------------------

const createMeetingBaseSchema = z
  .object({
    title: z.string().trim().min(3).max(180),
    type: meetingTypeSchema.optional(),
    meetingType: meetingTypeSchema.optional(),
    date: isoDateTimeSchema.optional(),
    startsAt: isoDateTimeSchema.optional(),
    endsAt: isoDateTimeSchema.optional().nullable(),
    mode: z.enum(['in_person', 'virtual', 'hybrid']).default('in_person'),
    location: z.string().trim().max(250).optional().nullable(),
    description: z.string().trim().max(8000).optional().nullable(),
    agenda: agendaSchema.default([]),
    confirmationDeadline: isoDateTimeSchema.optional().nullable(),
    inviteeIds: z.array(uuidSchema).max(2000).default([]),
    memberIds: z.array(uuidSchema).max(2000).optional(),
    organizerMemberId: uuidSchema.optional().nullable(),
    documentIds: z.array(uuidSchema).max(50).default([]),
  })
  .strict()

export const createMeetingSchema = createMeetingBaseSchema.refine(
  (value) => Boolean(value.date ?? value.startsAt),
  { message: 'Indica la fecha de la reunión (`date` o `startsAt`).', path: ['startsAt'] },
)

export const updateMeetingSchema = z
  .object({
    title: z.string().trim().min(3).max(180).optional(),
    type: meetingTypeSchema.optional(),
    meetingType: meetingTypeSchema.optional(),
    date: isoDateTimeSchema.optional(),
    startsAt: isoDateTimeSchema.optional(),
    endsAt: isoDateTimeSchema.optional().nullable(),
    mode: z.enum(['in_person', 'virtual', 'hybrid']).optional(),
    location: z.string().trim().max(250).optional().nullable(),
    description: z.string().trim().max(8000).optional().nullable(),
    agenda: agendaSchema.optional(),
    confirmationDeadline: isoDateTimeSchema.optional().nullable(),
    inviteeIds: z.array(uuidSchema).max(2000).optional(),
    memberIds: z.array(uuidSchema).max(2000).optional(),
    organizerMemberId: uuidSchema.optional().nullable(),
    documentIds: z.array(uuidSchema).max(50).optional(),
    version: z.string().trim().optional(),
    expectedUpdatedAt: z.string().trim().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Envía al menos un campo para actualizar.')

export const cancelMeetingSchema = z
  .object({
    reason: z.string().trim().min(3).max(2000),
  })
  .strict()

const agreementSchema = z
  .object({
    title: z.string().trim().min(3).max(180),
    detail: z.string().trim().max(4000).optional().nullable(),
    responsibleMemberId: uuidSchema.optional().nullable(),
    dueOn: isoDateSchema.optional().nullable(),
    status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']).default('pending'),
  })
  .strict()

export const closeMeetingSchema = z
  .object({
    minutes: z.string().trim().min(3).max(50000),
    agreements: z.array(agreementSchema).max(100).default([]),
    minutesPublic: z.boolean().default(true),
    generateFines: z.boolean().default(true),
  })
  .strict()

export const respondMeetingSchema = z
  .object({
    response: z.enum(['confirm', 'cannot-attend', 'cannot_attend']),
    justification: z.string().trim().max(4000).optional().nullable(),
    note: z.string().trim().max(2000).optional().nullable(),
  })
  .strict()

export const listMeetingsQuerySchema = z
  .object({
    status: z.nativeEnum(GovernanceMeetingStatus).optional(),
    type: z.string().trim().max(35).optional(),
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    search: z.string().trim().max(160).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

// -------------------------------- Asistencia --------------------------------

export const attendanceRecordSchema = z
  .object({
    memberId: uuidSchema,
    status: attendanceStatusSchema,
    note: z.string().trim().max(2000).optional().nullable(),
  })
  .strict()

export const attendanceBulkSchema = z
  .object({
    records: z.array(attendanceRecordSchema).min(1).max(2000),
  })
  .strict()
  .refine(
    (value) => new Set(value.records.map((record) => record.memberId)).size === value.records.length,
    'No se puede registrar dos veces al mismo socio en la misma reunión.',
  )

// ------------------------------ Justificaciones -----------------------------

export const createJustificationSchema = z
  .object({
    meetingId: uuidSchema,
    memberId: uuidSchema.optional(),
    explanation: z.string().trim().min(5).max(4000),
    fileId: uuidSchema.optional().nullable(),
  })
  .strict()

export const reviewJustificationSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    note: z.string().trim().min(3).max(2000),
  })
  .strict()

export const justificationStatusChangeSchema = z
  .object({
    status: justificationStatusSchema,
  })
  .strict()

export const listJustificationsQuerySchema = z
  .object({
    status: justificationStatusSchema.optional(),
    meetingId: uuidSchema.optional(),
    memberId: uuidSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

// ----------------------------------- Multas ----------------------------------

export const listFinesQuerySchema = z
  .object({
    status: z.nativeEnum(GovernanceFineStatus).optional(),
    meetingId: uuidSchema.optional(),
    memberId: uuidSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict()

export const generateFinesSchema = z
  .object({
    reason: z.string().trim().max(500).optional(),
    includeLate: z.boolean().default(false),
  })
  .strict()

export const approveFineSchema = z
  .object({
    note: z.string().trim().max(2000).optional(),
  })
  .strict()

export const exemptFineSchema = z
  .object({
    reason: z.string().trim().min(3).max(2000),
  })
  .strict()

export const payFineSchema = z
  .object({
    amount: moneyAmountSchema,
    method: z.enum(PAYMENT_METHODS).default('cash'),
    paidAt: isoDateSchema.optional(),
    externalReference: z.string().trim().max(120).optional().nullable(),
    note: z.string().trim().max(1000).optional(),
    idempotencyKey: z.string().trim().min(8).max(200).optional(),
  })
  .strict()

export const fineRulesSchema = z
  .object({
    enabled: z.boolean().optional(),
    fineAmount: moneyAmountSchema.optional(),
    mandatoryMeetingTypes: z.array(meetingTypeSchema).max(20).optional(),
    justificationDays: z.coerce.number().int().min(0).max(365).optional(),
    requiresApproval: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, 'Envía al menos un campo para actualizar.')

export const idParamSchema = uuidSchema

export type CreateActivityInput = z.infer<typeof createActivitySchema>
export type UpdateActivityInput = z.infer<typeof updateActivitySchema>
export type ActivityStatusChangeInput = z.infer<typeof activityStatusChangeSchema>
export type ListActivitiesQuery = z.infer<typeof listActivitiesQuerySchema>
export type CreateMeetingInput = z.infer<typeof createMeetingSchema>
export type UpdateMeetingInput = z.infer<typeof updateMeetingSchema>
export type CancelMeetingInput = z.infer<typeof cancelMeetingSchema>
export type CloseMeetingInput = z.infer<typeof closeMeetingSchema>
export type RespondMeetingInput = z.infer<typeof respondMeetingSchema>
export type ListMeetingsQuery = z.infer<typeof listMeetingsQuerySchema>
export type AttendanceRecordInput = z.infer<typeof attendanceRecordSchema>
export type AttendanceBulkInput = z.infer<typeof attendanceBulkSchema>
export type CreateJustificationInput = z.infer<typeof createJustificationSchema>
export type ReviewJustificationInput = z.infer<typeof reviewJustificationSchema>
export type ListJustificationsQuery = z.infer<typeof listJustificationsQuerySchema>
export type ListFinesQuery = z.infer<typeof listFinesQuerySchema>
export type GenerateFinesInput = z.infer<typeof generateFinesSchema>
export type ApproveFineInput = z.infer<typeof approveFineSchema>
export type ExemptFineInput = z.infer<typeof exemptFineSchema>
export type PayFineInput = z.infer<typeof payFineSchema>
export type FineRulesInput = z.infer<typeof fineRulesSchema>

export function parseGovernanceInput<T extends z.ZodTypeAny>(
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
        field: issue.path.join('.') || 'input',
        message: issue.message,
      })),
    )
  }

  return result.data
}
