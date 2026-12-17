import { z } from 'zod'

const email = z
  .string()
  .trim()
  .min(1, 'El correo es obligatorio.')
  .max(254, 'El correo es demasiado largo.')
  .email('Ingresa un correo válido.')
  .transform((value) => value.toLowerCase())

const password = z
  .string()
  .min(8, 'La contraseña debe tener al menos 8 caracteres.')
  .max(72, 'La contraseña no puede superar los 72 caracteres.')
  .regex(/[A-Za-z]/, 'La contraseña debe incluir al menos una letra.')
  .regex(/[0-9]/, 'La contraseña debe incluir al menos un número.')

export const registerSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'El nombre debe tener al menos 2 caracteres.')
    .max(160, 'El nombre es demasiado largo.'),
  email,
  password,
})

const loginIdentifier = z
  .string()
  .trim()
  .min(1, 'La cédula o el correo son obligatorios.')
  .max(254, 'El identificador es demasiado largo.')

export const loginSchema = z
  .object({
    // `email` se conserva por compatibilidad con el panel administrativo.
    // El Portal de Socios envía `identifier` para aceptar cédula o correo.
    email: loginIdentifier.optional(),
    identifier: loginIdentifier.optional(),
    password: z.string().min(1, 'La contraseña es obligatoria.').max(72),
  })
  .refine((value) => Boolean(value.identifier ?? value.email), {
    message: 'Ingresa tu cédula o correo electrónico.',
    path: ['identifier'],
  })

export const forgotPasswordSchema = z.object({ email })

export const refreshTokenSchema = z
  .object({
    refreshToken: z
      .string()
      .trim()
      .min(20, 'El refresh token no es válido.')
      .max(500, 'El refresh token no es válido.'),
  })
  .strict()

export const resetPasswordSchema = z
  .object({
    token: z
      .string()
      .trim()
      .min(20, 'El token de restablecimiento no es válido.')
      .max(500, 'El token de restablecimiento no es válido.'),
    password,
  })
  .strict()

export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string()
      .min(1, 'La contraseña actual es obligatoria.')
      .max(72, 'La contraseña actual no puede superar los 72 caracteres.'),
    newPassword: password,
  })
  .strict()

export type RegisterInput = z.infer<typeof registerSchema>
export type LoginInput = z.infer<typeof loginSchema>
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>
export type RefreshTokenInput = z.infer<typeof refreshTokenSchema>
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>
