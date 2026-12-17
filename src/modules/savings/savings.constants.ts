/**
 * Tipos de cuenta de fondos del socio. Son independientes entre sí y no deben
 * mezclarse en balances ni retiros.
 */
export const SAVINGS_ACCOUNT_TYPES = [
  'contribution_certificate',
  'ordinary_savings',
  'voluntary_credit_fund',
] as const

export type SavingsAccountType = (typeof SAVINGS_ACCOUNT_TYPES)[number]

export const SAVINGS_ACCOUNT_LABELS: Record<SavingsAccountType, string> = {
  contribution_certificate: 'Certificados de Aportación',
  ordinary_savings: 'Ahorro Ordinario',
  voluntary_credit_fund: 'Ahorro Anual',
}

/** Orden de prelación para bloquear fondos que respaldan créditos activos. */
export const SAVINGS_COLLATERAL_PRIORITY: SavingsAccountType[] = [
  'voluntary_credit_fund',
  'ordinary_savings',
  'contribution_certificate',
]

export function isSavingsAccountType(value: string): value is SavingsAccountType {
  return (SAVINGS_ACCOUNT_TYPES as readonly string[]).includes(value)
}
