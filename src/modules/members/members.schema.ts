import { z } from 'zod'
import { CoreMemberStatus } from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import {
  MEMBER_IDENTITY_TYPES,
  documentNumberError,
  isAtLeast18,
  normalizeIdentityType,
} from './member-identity'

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

const birthDateSchema = isoDateSchema.refine(
  (value) => isAtLeast18(value),
  'El socio debe tener al menos 18 años cumplidos.',
)

const fullNameSchema = z.string().trim().min(2).max(280)
const givenNamesSchema = z.string().trim().min(1, 'Los nombres son obligatorios.').max(140)
const familyNamesSchema = z.string().trim().min(1, 'Los apellidos son obligatorios.').max(140)
const identityTypeSchema = z.preprocess(
  (value) => normalizeIdentityType(value) ?? value,
  z.enum(MEMBER_IDENTITY_TYPES, {
    errorMap: () => ({
      message: 'Selecciona un tipo de documento válido: CEDULA, PASAPORTE o RUC.',
    }),
  }),
)
const identityNumberSchema = z
  .string()
  .trim()
  .min(1, 'El número de documento es obligatorio.')
  .max(60, 'El número de documento es demasiado largo.')
const emailSchema = z
  .string()
  .trim()
  .min(1, 'El correo electrónico es obligatorio.')
  .email('Ingresa un correo electrónico válido.')
  .max(255)
const phoneSchema = z.preprocess(
  (value) => (typeof value === 'string' ? value.replace(/[\s\-().]/g, '') : value),
  z
    .string()
    .regex(/^\d{10}$/, 'El teléfono debe tener exactamente 10 dígitos numéricos.'),
)
const addressSchema = z.string().trim().min(5).max(300)
const reasonSchema = z.string().trim().min(3).max(180)
const noteSchema = z.string().trim().max(2000)

const optionalProfileText = (max: number) => z.string().trim().max(max).optional()

const beneficiaryPhoneSchema = z.preprocess(
  (value) => {
    if (value === null || value === undefined) return undefined
    if (typeof value !== 'string') return value

    const digits = value.replace(/[\s\-().]/g, '').trim()
    return digits.length === 0 ? undefined : digits
  },
  z
    .string()
    .regex(
      /^\d{7,15}$/,
      'El teléfono del beneficiario debe tener entre 7 y 15 dígitos numéricos.',
    )
    .optional(),
)

const beneficiarySchema = z
  .object({
    fullName: z.string().trim().min(2, 'Los nombres y apellidos del beneficiario son obligatorios.').max(280),
    identityNumber: z
      .string()
      .trim()
      .regex(/^\d{10}$/, 'La cédula del beneficiario debe tener exactamente 10 dígitos numéricos.'),
    relationship: z.string().trim().max(80).optional().or(z.literal('')),
    phone: beneficiaryPhoneSchema,
  })
  .strict()

export const CONTACT_KINDS = ['email', 'phone', 'mobile', 'address', 'other'] as const
export type ContactKind = (typeof CONTACT_KINDS)[number]

const contactSchema = z
  .object({
    kind: z.enum(CONTACT_KINDS),
    value: z.string().trim().min(3).max(300),
    isPrimary: z.boolean().optional(),
  })
  .strict()

const baseMemberFields = {
  name: fullNameSchema.optional(),
  givenNames: givenNamesSchema.optional(),
  familyNames: familyNamesSchema.optional(),
  birthDate: isoDateSchema.nullable().optional(),
  birthPlace: optionalProfileText(160),
  nationality: optionalProfileText(80),
  occupation: optionalProfileText(160),
  identityType: identityTypeSchema.optional(),
  identityNumber: identityNumberSchema.optional(),
  email: emailSchema.optional(),
  phone: phoneSchema.optional(),
  address: addressSchema.optional(),
  city: optionalProfileText(120),
  province: optionalProfileText(120),
  contacts: z.array(contactSchema).max(20).optional(),
}

function validateNameShape(
  data: {
    name?: string
    givenNames?: string
    familyNames?: string
  },
  ctx: z.RefinementCtx,
): void {
  if (data.name !== undefined && (data.givenNames !== undefined || data.familyNames !== undefined)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['name'],
      message: 'Envíe `name` o `givenNames`/`familyNames`, no ambos.',
    })
  }
}

/**
 * Alta de socio del Panel Administrativo.
 *
 * Reglas de negocio (Módulo 1):
 * - tipo y número de documento obligatorios; cédula de 10 dígitos numéricos
 *   y única en la base de datos;
 * - nombres, apellidos, correo, teléfono (10 dígitos) y fecha de nacimiento
 *   obligatorios, con edad mínima de 18 años;
 * - el socio representante (`representedByMemberId`) y el patrocinador
 *   histórico (`recommendedByMemberId`) son opcionales y no bloquean el alta.
 *
 * Se conserva `personId`/`name` para compatibilidad con integraciones previas.
 */
export const createMemberSchema = z
  .object({
    personId: z.string().uuid().optional(),
    ...baseMemberFields,
    /** Patrocinador histórico opcional: se conserva por compatibilidad, no se exige en el alta. */
    recommendedByMemberId: z
      .string()
      .uuid('El socio patrocinador debe ser un UUID válido.')
      .optional(),
    /** Campo histórico opcional: ya no se exige en el alta. */
    isSocio15Septiembre: z.boolean().optional(),
    representedByMemberId: z
      .string()
      .uuid('El socio representante debe ser un UUID válido.')
      .optional(),
    beneficiary: beneficiarySchema.optional(),
    authorizationAccepted: z.boolean().optional(),
    termsAccepted: z.boolean().optional(),
    joinedOn: isoDateSchema.optional(),
    status: z.nativeEnum(CoreMemberStatus).optional(),
    /** Pago único de Aportación Inicial: solo método y referencia; los montos son fijos del servidor. */
    initialContributionMethod: z.enum(['cash', 'bank_transfer']).optional(),
    initialContributionReference: z.string().trim().max(120).optional(),
    reason: z.string().trim().max(180).optional(),
    note: noteSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    validateNameShape(data, ctx)

    if (data.personId) {
      if (data.name === undefined && data.givenNames === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['name'],
          message: 'Debe indicar el nombre del socio o vincular una persona existente con `personId`.',
        })
      }
      return
    }

    if (data.name === undefined) {
      if (data.givenNames === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['givenNames'],
          message: 'Los nombres son obligatorios.',
        })
      }
      if (data.familyNames === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['familyNames'],
          message: 'Los apellidos son obligatorios.',
        })
      }
    }

    if (data.identityType === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['identityType'],
        message: 'Selecciona el tipo de documento (CEDULA, PASAPORTE o RUC).',
      })
    }

    if (data.identityNumber === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['identityNumber'],
        message: 'El número de documento es obligatorio.',
      })
    } else if (data.identityType !== undefined) {
      const message = documentNumberError(data.identityType, data.identityNumber)
      if (message) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['identityNumber'],
          message,
        })
      }
    }

    if (data.email === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['email'],
        message: 'El correo electrónico es obligatorio.',
      })
    }

    if (data.phone === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['phone'],
        message: 'El teléfono es obligatorio.',
      })
    }

    if (data.birthDate === undefined || data.birthDate === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['birthDate'],
        message: 'La fecha de nacimiento es obligatoria.',
      })
    } else if (!isAtLeast18(data.birthDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['birthDate'],
        message: 'El socio debe tener al menos 18 años cumplidos.',
      })
    }

    if (data.authorizationAccepted !== true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['authorizationAccepted'],
        message: 'Debes autorizar a la Caja de Ahorro para registrar al socio.',
      })
    }

    if (data.termsAccepted !== true) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['termsAccepted'],
        message: 'Debes aceptar los términos y condiciones de la Caja de Ahorro.',
      })
    }
  })

export const updateMemberSchema = z
  .object({
    name: fullNameSchema.optional(),
    givenNames: givenNamesSchema.optional(),
    familyNames: familyNamesSchema.optional(),
    birthDate: birthDateSchema.nullable().optional(),
    birthPlace: optionalProfileText(160),
    nationality: optionalProfileText(80),
    occupation: optionalProfileText(160),
    identityType: identityTypeSchema.optional(),
    identityNumber: identityNumberSchema.optional(),
    email: emailSchema.optional(),
    phone: phoneSchema.optional(),
    address: addressSchema.optional(),
    city: optionalProfileText(120),
    province: optionalProfileText(120),
    contacts: z.array(contactSchema).max(20).optional(),
    /** Campo histórico opcional: no condiciona el guardado ni exige representante. */
    isSocio15Septiembre: z.boolean().optional(),
    representedByMemberId: z
      .string()
      .uuid('El socio representante debe ser un UUID válido.')
      .optional(),
    beneficiary: beneficiarySchema.optional(),
    authorizationAccepted: z.boolean().optional(),
    termsAccepted: z.boolean().optional(),
    /** Permite cambiar el estado desde la edición del socio usando el enum real de `core.members.status`. */
    status: z.nativeEnum(CoreMemberStatus).optional(),
    version: z.coerce.number().int().min(1).optional(),
    reason: z.string().trim().max(500).optional(),
    note: noteSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    validateNameShape(data, ctx)

    const editableKeys = Object.keys(data).filter(
      (key) => key !== 'reason' && key !== 'version',
    )

    if (editableKeys.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [],
        message: 'Debe enviar al menos un campo editable del socio.',
      })
    }

    if (
      data.identityType !== undefined &&
      data.identityNumber !== undefined
    ) {
      const message = documentNumberError(data.identityType, data.identityNumber)
      if (message) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['identityNumber'],
          message,
        })
      }
    }

    if (data.authorizationAccepted === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['authorizationAccepted'],
        message: 'La autorización a la Caja de Ahorro debe estar aceptada.',
      })
    }

    if (data.termsAccepted === false) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['termsAccepted'],
        message: 'Los términos y condiciones deben estar aceptados.',
      })
    }
  })

export const changeMemberStatusSchema = z
  .object({
    status: z.nativeEnum(CoreMemberStatus),
    reason: reasonSchema,
    effectiveOn: isoDateSchema.optional(),
    note: noteSchema.optional(),
    contributionMissesAtDecision: z.coerce.number().int().min(0).max(120).optional(),
    version: z.coerce.number().int().min(1).optional(),
  })
  .strict()

export const memberIdParamSchema = z.string().uuid('El identificador del socio debe ser un UUID válido.')

export const MEMBER_DOCUMENT_TYPES = [
  'cedula',
  'planilla_luz',
  'solicitud_ingreso',
  'contrato',
  'certificado_aporte',
  'otro',
] as const

export const MEMBER_DOCUMENT_CONTENT_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/plain',
] as const

export const uploadMemberDocumentSchema = z
  .object({
    documentType: z.enum(MEMBER_DOCUMENT_TYPES),
    fileName: z.string().trim().min(3).max(255),
    contentType: z.enum(MEMBER_DOCUMENT_CONTENT_TYPES),
    contentBase64: z.string().trim().min(16).max(1_500_000),
  })
  .strict()

export const documentIdParamSchema = z
  .string()
  .uuid('El identificador del documento debe ser un UUID válido.')

export type UploadMemberDocumentInput = z.infer<typeof uploadMemberDocumentSchema>

export const MEMBER_SORTS = [
  'joinedOn:asc',
  'joinedOn:desc',
  'name:asc',
  'name:desc',
  'memberCode:asc',
  'memberCode:desc',
  'status:asc',
  'status:desc',
  'createdAt:asc',
  'createdAt:desc',
] as const

export const listMembersQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    status: z.nativeEnum(CoreMemberStatus).optional(),
    search: z.string().trim().min(1).max(160).optional(),
    sort: z.enum(MEMBER_SORTS).default('joinedOn:desc'),
  })
  .strict()

export type CreateMemberInput = z.infer<typeof createMemberSchema>
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>
export type ChangeMemberStatusInput = z.infer<typeof changeMemberStatusSchema>
export type ListMembersQuery = z.infer<typeof listMembersQuerySchema>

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
