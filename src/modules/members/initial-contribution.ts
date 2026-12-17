import { centsToMoney, moneyToCents } from '../finance/finance.constants'

/**
 * Aportación Inicial del socio: pago único de valores fijos definidos por la Caja.
 * El operador no puede modificarlos desde el formulario de alta; el backend
 * siempre calcula el desglose con estas constantes.
 */
export const INITIAL_CONTRIBUTION_TOTAL_AMOUNT = '50.00'
export const INITIAL_CONTRIBUTION_INSURANCE_AMOUNT = '5.00'

export type InitialContributionConfig = {
  label: string
  currency: string
  oneTime: true
  totalAmount: string
  insuranceAmount: string
  netAmount: string
}

export function initialContributionConfig(): InitialContributionConfig {
  const totalCents = moneyToCents(INITIAL_CONTRIBUTION_TOTAL_AMOUNT)
  const insuranceCents = moneyToCents(INITIAL_CONTRIBUTION_INSURANCE_AMOUNT)
  const netCents = totalCents - insuranceCents

  if (totalCents <= 0 || insuranceCents < 0 || netCents < 0) {
    throw new Error('Configuración inválida de Aportación Inicial y Seguro de Desgravamen.')
  }

  return {
    label: 'Aportación Inicial',
    currency: 'USD',
    oneTime: true,
    totalAmount: centsToMoney(totalCents),
    insuranceAmount: centsToMoney(insuranceCents),
    netAmount: centsToMoney(netCents),
  }
}
