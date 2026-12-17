/**
 * Reglas de identidad y validación documental para el alta y edición de socios.
 * Se comparten entre los esquemas Zod (entrada HTTP) y el servicio (defensa en
 * profundidad antes de persistir en PostgreSQL).
 */

export const MEMBER_IDENTITY_TYPES = ['CEDULA', 'PASAPORTE', 'RUC'] as const
export type MemberIdentityType = (typeof MEMBER_IDENTITY_TYPES)[number]

export const MEMBER_IDENTITY_LABELS: Record<MemberIdentityType, string> = {
  CEDULA: 'Cédula',
  PASAPORTE: 'Pasaporte',
  RUC: 'RUC',
}

/**
 * Normaliza los valores históricos (`cedula`, `passport`, `ruc`, con o sin
 * tildes/mayúsculas) al catálogo canónico del formulario administrativo.
 */
export function normalizeIdentityType(value: unknown): MemberIdentityType | null {
  if (typeof value !== 'string') return null

  const normalized = value
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[\s._-]/g, '')

  if (normalized === 'CEDULA' || normalized === 'CI' || normalized === 'CC') return 'CEDULA'
  if (normalized === 'PASAPORTE' || normalized === 'PASSPORT') return 'PASAPORTE'
  if (normalized === 'RUC') return 'RUC'

  return null
}

/** Número de documento canónico: sin separadores y en mayúsculas. */
export function normalizeDocumentNumber(type: MemberIdentityType, value: string): string {
  const raw = value.trim().toUpperCase()
  if (type === 'PASAPORTE') return raw.replace(/[\s.\-]/g, '')
  return raw.replace(/[\s.\-]/g, '')
}

/** Devuelve un mensaje en español si el número no cumple el formato de su tipo. */
export function documentNumberError(type: MemberIdentityType, value: string): string | null {
  const normalized = normalizeDocumentNumber(type, value)

  if (!normalized) return 'El número de documento es obligatorio.'

  if (type === 'CEDULA') {
    if (!/^[0-9]{10}$/.test(normalized)) {
      return 'La cédula debe tener exactamente 10 dígitos numéricos'
    }
    return null
  }

  if (type === 'RUC') {
    if (!/^\d{13}$/.test(normalized)) {
      return 'El RUC debe tener exactamente 13 dígitos numéricos.'
    }
    return null
  }

  if (!/^[A-Z0-9]{5,20}$/.test(normalized)) {
    return 'El pasaporte debe tener entre 5 y 20 caracteres alfanuméricos.'
  }

  return null
}

/** Edad cumplida en años a la fecha indicada (YYYY-MM-DD, por defecto hoy). */
export function ageInYears(birthDate: string, todayIso = new Date().toISOString().slice(0, 10)): number {
  const [birthYear, birthMonth, birthDay] = birthDate.split('-').map(Number)
  const [todayYear, todayMonth, todayDay] = todayIso.split('-').map(Number)

  if (!birthYear || !birthMonth || !birthDay || !todayYear || !todayMonth || !todayDay) {
    return -1
  }

  let age = todayYear - birthYear
  if (todayMonth < birthMonth || (todayMonth === birthMonth && todayDay < birthDay)) {
    age -= 1
  }

  return age
}

export function isAtLeast18(birthDate: string): boolean {
  return ageInYears(birthDate) >= 18
}
