import { AppError } from '../../utils/AppError'

/**
 * Catálogo de métodos de amortización soportados por el contrato de crédito.
 * `simple_interest` y `outstanding_balance` se comportan como interés corriente
 * con capital al vencimiento: no capitalizan intereses.
 */
export const AMORTIZATION_METHODS = [
  'french',
  'constant_principal',
  'simple_interest',
  'outstanding_balance',
] as const
export type AmortizationMethod = (typeof AMORTIZATION_METHODS)[number]

export const RATE_PERIODS = ['annual', 'monthly'] as const
export type RatePeriod = (typeof RATE_PERIODS)[number]

export const RATE_CONVENTIONS = ['nominal', 'effective'] as const
export type RateConvention = (typeof RATE_CONVENTIONS)[number]

export const PAYMENT_FREQUENCIES = [1, 2, 3, 6, 12] as const
export type PaymentFrequency = (typeof PAYMENT_FREQUENCIES)[number]

/** Modalidad de pago del crédito definida en el catálogo y la solicitud. */
export const PAYMENT_MODALITIES = ['CAPITAL_MAS_INTERES', 'SOLO_INTERES'] as const
export type PaymentModality = (typeof PAYMENT_MODALITIES)[number]

/**
 * Traduce la modalidad elegida en la solicitud al método de amortización:
 * - `SOLO_INTERES`: interés mensual y capital al vencimiento (interés simple).
 * - `CAPITAL_MAS_INTERES`: sistema alemán, abono fijo a capital e interés
 *   decreciente sobre el saldo insoluto (capital constante).
 */
export function modalityAmortizationMethod(modality: string): AmortizationMethod {
  return modality === 'SOLO_INTERES' ? 'simple_interest' : 'constant_principal'
}

export const CREDIT_ACCOUNT_CODES = {
  receivable: 'LOAN-RECEIVABLE',
  interestReceivable: 'LOAN-INT-RECV',
} as const

export function addMonthsIso(dateIso: string, months: number): string {
  const [yearPart, monthPart, dayPart] = dateIso.slice(0, 10).split('-')
  const year = Number(yearPart)
  const month = Number(monthPart)
  const day = Number(dayPart)

  if (!year || !month || !day) {
    throw new AppError(422, 'INVALID_DATE', `La fecha "${dateIso}" no es válida.`)
  }

  const targetMonthIndex = month - 1 + months
  const targetYear = year + Math.floor(targetMonthIndex / 12)
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate()
  const targetDay = Math.min(day, lastDay)

  return `${targetYear}-${String(normalizedMonth + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`
}

export function addDaysIso(dateIso: string, days: number): string {
  const [yearPart, monthPart, dayPart] = dateIso.slice(0, 10).split('-').map(Number)
  const date = new Date(Date.UTC(yearPart!, monthPart! - 1, dayPart!))
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** Meses completos transcurridos entre dos fechas de negocio. */
export function fullMonthsBetween(fromIso: string, toIso: string): number {
  const [fromYear, fromMonth, fromDay] = fromIso.slice(0, 10).split('-').map(Number)
  const [toYear, toMonth, toDay] = toIso.slice(0, 10).split('-').map(Number)

  let months = (toYear! - fromYear!) * 12 + (toMonth! - fromMonth!)
  if (toDay! < fromDay!) months -= 1

  return Math.max(months, 0)
}

export function periodicRateFor(input: {
  interestRatePercent: string
  ratePeriod: string
  paymentFrequencyMonths: number
}): number {
  const rate = Number(input.interestRatePercent) / 100
  if (!Number.isFinite(rate) || rate < 0) {
    throw new AppError(422, 'INVALID_INTEREST_RATE', 'La tasa de interés no es válida.')
  }

  if (input.ratePeriod === 'annual') {
    return rate * (input.paymentFrequencyMonths / 12)
  }

  if (input.ratePeriod === 'monthly') {
    return rate * input.paymentFrequencyMonths
  }

  throw new AppError(
    422,
    'INVALID_RATE_PERIOD',
    `El período de tasa "${input.ratePeriod}" no es soportado (annual|monthly).`,
  )
}

export type ScheduleRow = {
  installmentNo: number
  dueOn: string
  openingPrincipalCents: number
  plannedPrincipalCents: number
  plannedInterestCents: number
  plannedPaymentCents: number
}

export type ScheduleInput = {
  principalCents: number
  termMonths: number
  paymentFrequencyMonths: number
  interestRatePercent: string
  ratePeriod: string
  amortizationMethod: string
  startDate: string
}

/**
 * Genera el cronograma de cuotas en centavos. El interés se calcula sobre el
 * saldo insoluto y se redondea por cuota (medio hacia arriba); la última cuota
 * ajusta el capital para que la suma sea exactamente el principal.
 */
export function buildSchedule(input: ScheduleInput): ScheduleRow[] {
  if (input.principalCents <= 0) {
    throw new AppError(422, 'INVALID_LOAN_AMOUNT', 'El monto del préstamo debe ser positivo.')
  }

  if (!Number.isInteger(input.termMonths) || input.termMonths <= 0) {
    throw new AppError(422, 'INVALID_TERM', 'El plazo debe ser un número entero de meses.')
  }

  if (
    !Number.isInteger(input.paymentFrequencyMonths) ||
    input.paymentFrequencyMonths <= 0 ||
    input.termMonths % input.paymentFrequencyMonths !== 0
  ) {
    throw new AppError(
      422,
      'INVALID_TERM_FREQUENCY',
      'El plazo debe ser divisible entre la frecuencia de pago configurada.',
    )
  }

  const periods = input.termMonths / input.paymentFrequencyMonths
  const rate = periodicRateFor(input)

  if (!AMORTIZATION_METHODS.includes(input.amortizationMethod as AmortizationMethod)) {
    throw new AppError(
      422,
      'INVALID_AMORTIZATION_METHOD',
      `El método de amortización "${input.amortizationMethod}" no es soportado.`,
    )
  }

  const rows: ScheduleRow[] = []
  let remaining = input.principalCents

  if (input.amortizationMethod === 'french') {
    const paymentCents =
      rate === 0
        ? Math.round(input.principalCents / periods)
        : Math.round(
            (input.principalCents * rate) / (1 - Math.pow(1 + rate, -periods)),
          )

    if (paymentCents <= 0) {
      throw new AppError(422, 'INVALID_INSTALLMENT', 'La cuota calculada no es válida.')
    }

    for (let index = 1; index <= periods; index += 1) {
      const interestCents = Math.round(remaining * rate)
      const plannedPrincipalCents =
        index === periods
          ? remaining
          : Math.min(Math.max(paymentCents - interestCents, 0), remaining)

      if (plannedPrincipalCents <= 0 && index < periods) {
        throw new AppError(
          422,
          'INVALID_INSTALLMENT',
          'La cuota no cubre los intereses generados; revise la tasa y el plazo.',
        )
      }

      rows.push({
        installmentNo: index,
        dueOn: addMonthsIso(input.startDate, index * input.paymentFrequencyMonths),
        openingPrincipalCents: remaining,
        plannedPrincipalCents,
        plannedInterestCents: interestCents,
        plannedPaymentCents: plannedPrincipalCents + interestCents,
      })

      remaining -= plannedPrincipalCents
    }
  } else if (input.amortizationMethod === 'constant_principal') {
    // Sistema alemán: abono fijo a capital (se ajusta el residuo en la última
    // cuota) e interés decreciente calculado sobre el saldo pendiente actual.
    const basePrincipal = Math.floor(input.principalCents / periods)
    let allocated = 0

    for (let index = 1; index <= periods; index += 1) {
      const plannedPrincipalCents =
        index === periods ? input.principalCents - allocated : basePrincipal
      const interestCents = Math.round(remaining * rate)

      rows.push({
        installmentNo: index,
        dueOn: addMonthsIso(input.startDate, index * input.paymentFrequencyMonths),
        openingPrincipalCents: remaining,
        plannedPrincipalCents,
        plannedInterestCents: interestCents,
        plannedPaymentCents: plannedPrincipalCents + interestCents,
      })

      allocated += plannedPrincipalCents
      remaining -= plannedPrincipalCents
    }
  } else {
    // Interés corriente con capital al vencimiento.
    for (let index = 1; index <= periods; index += 1) {
      const plannedPrincipalCents = index === periods ? remaining : 0
      const interestCents = Math.round(remaining * rate)

      rows.push({
        installmentNo: index,
        dueOn: addMonthsIso(input.startDate, index * input.paymentFrequencyMonths),
        openingPrincipalCents: remaining,
        plannedPrincipalCents,
        plannedInterestCents: interestCents,
        plannedPaymentCents: plannedPrincipalCents + interestCents,
      })

      remaining -= plannedPrincipalCents
    }
  }

  const totalPrincipal = rows.reduce((sum, row) => sum + row.plannedPrincipalCents, 0)
  if (totalPrincipal !== input.principalCents) {
    throw new AppError(
      500,
      'SCHEDULE_MISMATCH',
      'El cronograma generado no suma el principal del préstamo.',
    )
  }

  return rows
}

/**
 * Principal máximo que puede financiarse con una capacidad de pago periódica.
 * Se usa para el límite por capacidad del socio.
 */
export function principalFromPaymentCapacity(input: {
  capacityCents: number
  periodicRate: number
  periods: number
}): number {
  if (input.capacityCents <= 0 || input.periods <= 0) return 0

  if (input.periodicRate === 0) {
    return Math.round(input.capacityCents * input.periods)
  }

  return Math.round(
    (input.capacityCents * (1 - Math.pow(1 + input.periodicRate, -input.periods))) /
      input.periodicRate,
  )
}
