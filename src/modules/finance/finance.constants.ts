export const FUND_CODES = ['savings', 'insurance', 'loan', 'fine'] as const
export type FundCode = (typeof FUND_CODES)[number]

export const TREASURY_MOVEMENT_TYPES = [
  'deposit',
  'withdrawal',
  'income',
  'expense',
] as const
export type TreasuryMovementType = (typeof TREASURY_MOVEMENT_TYPES)[number]

export const PAYMENT_METHODS = [
  'cash',
  'bank_transfer',
  'bank_deposit',
  'card',
  'check',
  'other',
] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

/** Medio de pago normalizado para trazabilidad contable/SEPS. */
export const MEDIO_PAGO = ['EFECTIVO', 'TRANSFERENCIA'] as const
export type MedioPago = (typeof MEDIO_PAGO)[number]

export function medioPagoFor(method: string | null | undefined): MedioPago {
  const normalized = (method ?? '').trim().toLowerCase()

  if (['bank_transfer', 'bank_deposit', 'card', 'check'].includes(normalized)) {
    return 'TRANSFERENCIA'
  }

  return 'EFECTIVO'
}

/**
 * Método legacy para acreditaciones internas que no pasan por caja. El medio
 * canónico sigue siendo `TRANSFERENCIA`; el tipo de operación se distingue por
 * `payment_kind`.
 */
export const INTERNAL_CREDIT_METHOD = 'other'

export type FundAccountPrefix = 'SAV' | 'INS' | 'LOAN' | 'FINE'

export type FundDefinition = {
  code: FundCode
  name: string
  fundKind: string
  prefix: FundAccountPrefix
}

/**
 * Los cuatro fondos separados del dominio ASOCIA. Cada uno tiene una cuenta de
 * caja (activo) y cuentas de ingreso/egreso para registrar movimientos
 * administrativos. El fondo de ahorro añade la cuenta de pasivo por ahorros de
 * socios, que es la contrapartida de aportaciones y retiros.
 */
export const FUND_DEFINITIONS: FundDefinition[] = [
  { code: 'savings', name: 'Fondo de Ahorro', fundKind: 'savings', prefix: 'SAV' },
  { code: 'insurance', name: 'Fondo de Seguro', fundKind: 'insurance', prefix: 'INS' },
  { code: 'loan', name: 'Fondo de Crédito', fundKind: 'credit', prefix: 'LOAN' },
  { code: 'fine', name: 'Fondo de Multas', fundKind: 'fines', prefix: 'FINE' },
]

export function fundDefinition(code: FundCode): FundDefinition {
  const definition = FUND_DEFINITIONS.find((item) => item.code === code)
  if (!definition) throw new Error(`FUND_DEFINITION_NOT_FOUND:${code}`)
  return definition
}

export const ACCOUNT_CODES = {
  cash: (prefix: string) => `${prefix}-CASH`,
  memberSavings: 'SAV-MEMBER',
  memberCertificate: 'SAV-CERTIFICATE',
  voluntaryCredit: 'LOAN-VOLUNTARY',
  profitDistribution: 'LOAN-PROFIT-DIST',
  income: (prefix: string) => `${prefix}-INCOME`,
  expense: (prefix: string) => `${prefix}-EXPENSE`,
}

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/

/** Fecha de negocio en UTC con formato YYYY-MM-DD. */
export function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

export function isPeriodKey(value: string): boolean {
  return PERIOD_PATTERN.test(value)
}

export function currentPeriod(): string {
  return todayIso().slice(0, 7)
}

/** Primer y último día del período `YYYY-MM`. */
export function periodBounds(period: string): { start: string; end: string } {
  if (!isPeriodKey(period)) {
    throw new Error(`INVALID_PERIOD:${period}`)
  }

  const [yearPart, monthPart] = period.split('-')
  const year = Number(yearPart)
  const month = Number(monthPart)
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()

  return {
    start: `${period}-01`,
    end: `${period}-${String(lastDay).padStart(2, '0')}`,
  }
}

export function periodOfDate(value: string): string {
  return value.slice(0, 7)
}

/** Convierte un monto decimal a centavos para operar sin flotantes. */
export function moneyToCents(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0

  const text = typeof value === 'number' ? value.toFixed(2) : String(value).trim()
  const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(text)

  if (!match) {
    const parsed = Number(text)
    if (!Number.isFinite(parsed)) return 0
    return Math.round(parsed * 100)
  }

  const sign = match[1] === '-' ? -1 : 1
  const whole = Number(match[2] ?? '0')
  const fraction = Number((match[3] ?? '').padEnd(2, '0') || '0')

  return sign * (whole * 100 + fraction)
}

export function centsToMoney(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const absolute = Math.abs(Math.trunc(cents))
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, '0')}`
}

export function moneyMath(value: unknown): string {
  return centsToMoney(moneyToCents(value as string | number | null | undefined))
}
