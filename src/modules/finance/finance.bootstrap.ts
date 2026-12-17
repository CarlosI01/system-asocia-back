import type { EntityManager } from 'typeorm'
import {
  CashAccount,
  ContributionPlan,
  Fund,
  LedgerAccount,
} from '../../entities'
import {
  ACCOUNT_CODES,
  FUND_DEFINITIONS,
  fundDefinition,
  todayIso,
} from './finance.constants'

/**
 * Garantiza el catálogo financiero mínimo para operar aportaciones, tesorería y
 * libro mayor. Es idempotente: no duplica fondos, cuentas ni planes existentes.
 * Se invoca desde el seed; no se ejecuta en cada arranque.
 */
export async function ensureFinanceCatalog(
  manager: EntityManager,
  associationId: string,
): Promise<void> {
  for (const definition of FUND_DEFINITIONS) {
    let fund = await manager.findOne(Fund, {
      where: { associationId, code: definition.code },
    })

    if (!fund) {
      fund = await manager.save(
        manager.create(Fund, {
          associationId,
          code: definition.code,
          name: definition.name,
          fundKind: definition.fundKind,
          currency: 'USD',
          restricted: true,
          active: true,
        }),
      )
    }

    const prefix = fundDefinition(definition.code).prefix

    const accountDefinitions:
      Array<{ code: string; name: string; accountClass: string; normalSide: string }> = [
        {
          code: ACCOUNT_CODES.cash(prefix),
          name: `Caja ${fund.name}`,
          accountClass: 'asset',
          normalSide: 'debit',
        },
        {
          code: ACCOUNT_CODES.income(prefix),
          name: `Ingresos ${fund.name}`,
          accountClass: 'income',
          normalSide: 'credit',
        },
        {
          code: ACCOUNT_CODES.expense(prefix),
          name: `Egresos ${fund.name}`,
          accountClass: 'expense',
          normalSide: 'debit',
        },
      ]

    if (definition.code === 'savings') {
      accountDefinitions.push(
        {
          code: ACCOUNT_CODES.memberSavings,
          name: 'Ahorro ordinario de socios',
          accountClass: 'liability',
          normalSide: 'credit',
        },
        {
          code: ACCOUNT_CODES.memberCertificate,
          name: 'Certificados de aportación de socios',
          accountClass: 'liability',
          normalSide: 'credit',
        },
      )
    }

    if (definition.code === 'loan') {
      accountDefinitions.push(
        {
          code: ACCOUNT_CODES.voluntaryCredit,
          name: 'Fondo voluntario para crédito de socios',
          accountClass: 'liability',
          normalSide: 'credit',
        },
        {
          code: ACCOUNT_CODES.profitDistribution,
          name: 'Distribución de rendimientos de crédito',
          accountClass: 'expense',
          normalSide: 'debit',
        },
      )
    }

    let cashLedgerAccount: LedgerAccount | null = null

    for (const accountDefinition of accountDefinitions) {
      let account = await manager.findOne(LedgerAccount, {
        where: { fundId: fund.id, code: accountDefinition.code },
      })

      if (!account) {
        account = await manager.save(
          manager.create(LedgerAccount, {
            fundId: fund.id,
            parentAccountId: null,
            code: accountDefinition.code,
            name: accountDefinition.name,
            accountClass: accountDefinition.accountClass,
            normalSide: accountDefinition.normalSide,
            active: true,
          }),
        )
      }

      if (accountDefinition.code === ACCOUNT_CODES.cash(prefix)) {
        cashLedgerAccount = account
      }
    }

    if (cashLedgerAccount) {
      const existingCash = await manager.findOne(CashAccount, {
        where: { fundId: fund.id, ledgerAccountId: cashLedgerAccount.id },
      })

      if (!existingCash) {
        await manager.save(
          manager.create(CashAccount, {
            fundId: fund.id,
            ledgerAccountId: cashLedgerAccount.id,
            name: 'Caja principal',
            cashAccountKind: 'cash',
            externalReferenceMasked: null,
            active: true,
          }),
        )
      }
    }
  }

  const activePlan = await manager.findOne(ContributionPlan, {
    where: { associationId, status: 'active' },
  })

  if (!activePlan) {
    await manager.save(
      manager.create(ContributionPlan, {
        associationId,
        code: 'STANDARD',
        amount: '25.00',
        dueDay: 1,
        graceDays: 5,
        effectiveFrom: todayIso(),
        effectiveTo: null,
        refundable: true,
        status: 'active',
      }),
    )
  }
}
