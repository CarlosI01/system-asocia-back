import { centsToMoney, moneyToCents } from '../finance/finance.constants'

/**
 * Aportación Inicial del socio: pago único definido en la Configuración
 * institucional. El Seguro de Desgravamen es la porción fija que se descuenta
 * del total; el operador no edita el monto desde el formulario de alta y el
 * backend siempre calcula el desglose con el monto configurado.
 */
export const INITIAL_CONTRIBUTION_TOTAL_AMOUNT = '20.00'
export const INITIAL_CONTRIBUTION_INSURANCE_AMOUNT = '5.00'

export type InitialContributionConfig = {
  label: string
  currency: string
  oneTime: true
  totalAmount: string
  insuranceAmount: string
  netAmount: string
}

export function initialContributionConfig(
  totalAmount: string = INITIAL_CONTRIBUTION_TOTAL_AMOUNT,
): InitialContributionConfig {
  const totalCents = moneyToCents(totalAmount)
  const configuredInsuranceCents = moneyToCents(INITIAL_CONTRIBUTION_INSURANCE_AMOUNT)

  if (!Number.isFinite(totalCents) || totalCents < 0 || configuredInsuranceCents < 0) {
    throw new Error('Configuración inválida de Aportación Inicial y Seguro de Desgravamen.')
  }

  const insuranceCents =
    totalCents === 0 ? 0 : Math.min(configuredInsuranceCents, totalCents)
  const netCents = totalCents - insuranceCents

  return {
    label: 'Aportación Inicial',
    currency: 'USD',
    oneTime: true,
    totalAmount: centsToMoney(totalCents),
    insuranceAmount: centsToMoney(insuranceCents),
    netAmount: centsToMoney(netCents),
  }
}
