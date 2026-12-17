import type { EntityManager } from 'typeorm'
import {
  CashAccount,
  Fund,
  IdempotencyRequest,
  JournalEntry,
  JournalLine,
  LedgerAccount,
} from '../../entities'
import { FinanceJournalStatus } from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { hmacHex, sha256Hex } from '../../utils/crypto'
import {
  ACCOUNT_CODES,
  fundDefinition,
  moneyToCents,
  centsToMoney,
  todayIso,
  periodOfDate,
  type FundCode,
} from './finance.constants'
import {
  SAVINGS_COLLATERAL_PRIORITY,
  type SavingsAccountType,
} from '../savings/savings.constants'

export type FundAccountSet = {
  fund: Fund
  cashAccount: CashAccount
  cash: LedgerAccount
  income: LedgerAccount
  expense: LedgerAccount
  memberSavings: LedgerAccount | null
  memberCertificate: LedgerAccount | null
  voluntaryCredit: LedgerAccount | null
  profitDistribution: LedgerAccount | null
}

export type MemberFundBalances = {
  certificates: string
  ordinary: string
  voluntary: string
  total: string
  blocked: string
  activeLoanOutstanding: string
  blockedByType: {
    contribution_certificate: string
    ordinary_savings: string
    voluntary_credit_fund: string
  }
  available: {
    contribution_certificate: string
    ordinary_savings: string
    voluntary_credit_fund: string
    total: string
  }
}

export type JournalLineSpec = {
  accountId: string
  memberId?: string | null
  loanId?: string | null
  debitCents: number
  creditCents: number
  note?: string | null
}

export type CreateJournalEntryInput = {
  fundId: string
  entryNumber: string
  bookedOn: string
  description: string
  sourceType: string
  sourceId?: string | null
  status?: FinanceJournalStatus
  reversalOfId?: string | null
  createdBy: string
  postedBy: string
  lines: JournalLineSpec[]
}

export type IdempotencyReservation = {
  record: IdempotencyRequest | null
  existingResourceId: string | null
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value)
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }

  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()

    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(',')}}`
  }

  return JSON.stringify(value)
}

/** Serializa la asociación para generar secuencias de recibos sin colisiones. */
export async function lockAssociation(
  manager: EntityManager,
  associationId: string,
): Promise<void> {
  const rows = await manager.query<Array<{ id: string }>>(
    'SELECT id FROM core.associations WHERE id = $1 FOR UPDATE',
    [associationId],
  )

  if (rows.length === 0) {
    throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'La organización no existe.')
  }
}

export async function getFundForUpdate(
  manager: EntityManager,
  associationId: string,
  code: string,
): Promise<Fund> {
  const fund = await manager.findOne(Fund, {
    where: { associationId, code },
    lock: { mode: 'pessimistic_write' },
  })

  if (!fund) {
    throw new AppError(404, 'FUND_NOT_FOUND', `El fondo "${code}" no existe en esta organización.`)
  }

  if (!fund.active) {
    throw new AppError(409, 'FUND_INACTIVE', `El fondo "${code}" está inactivo.`)
  }

  return fund
}

export async function getFundForRead(
  manager: EntityManager,
  associationId: string,
  code: string,
): Promise<Fund> {
  const fund = await manager.findOne(Fund, { where: { associationId, code } })

  if (!fund) {
    throw new AppError(404, 'FUND_NOT_FOUND', `El fondo "${code}" no existe en esta organización.`)
  }

  return fund
}

export async function getFundAccounts(
  manager: EntityManager,
  fund: Fund,
): Promise<FundAccountSet> {
  const definition = fundDefinition(fund.code as FundCode)
  const accounts = await manager.find(LedgerAccount, {
    where: { fundId: fund.id, active: true },
  })

  const byCode = new Map(accounts.map((account) => [account.code, account]))

  const cash = byCode.get(ACCOUNT_CODES.cash(definition.prefix))
  const income = byCode.get(ACCOUNT_CODES.income(definition.prefix))
  const expense = byCode.get(ACCOUNT_CODES.expense(definition.prefix))
  const memberSavings =
    fund.code === 'savings' ? byCode.get(ACCOUNT_CODES.memberSavings) ?? null : null
  const memberCertificate =
    fund.code === 'savings' ? byCode.get(ACCOUNT_CODES.memberCertificate) ?? null : null
  const voluntaryCredit =
    fund.code === 'loan' ? byCode.get(ACCOUNT_CODES.voluntaryCredit) ?? null : null
  const profitDistribution =
    fund.code === 'loan' ? byCode.get(ACCOUNT_CODES.profitDistribution) ?? null : null

  if (
    !cash ||
    !income ||
    !expense ||
    (fund.code === 'savings' && (!memberSavings || !memberCertificate)) ||
    (fund.code === 'loan' && (!voluntaryCredit || !profitDistribution))
  ) {
    throw new AppError(
      500,
      'FUND_NOT_CONFIGURED',
      `El fondo "${fund.code}" no tiene su catálogo contable completo.`,
    )
  }

  let cashAccount = await manager.findOne(CashAccount, {
    where: { fundId: fund.id, ledgerAccountId: cash.id, active: true },
  })

  if (!cashAccount) {
    cashAccount = await manager.findOne(CashAccount, {
      where: { fundId: fund.id, active: true },
    })
  }

  if (!cashAccount) {
    throw new AppError(
      500,
      'FUND_NOT_CONFIGURED',
      `El fondo "${fund.code}" no tiene una cuenta de caja activa.`,
    )
  }

  return {
    fund,
    cashAccount,
    cash,
    income,
    expense,
    memberSavings: memberSavings ?? null,
    memberCertificate: memberCertificate ?? null,
    voluntaryCredit: voluntaryCredit ?? null,
    profitDistribution: profitDistribution ?? null,
  }
}

type BalanceRow = { balance: string }
type CashFlowRow = { inflows: string; outflows: string; movements: string }

export async function cashBalance(
  manager: EntityManager,
  cashLedgerAccountId: string,
  filters: { before?: string; from?: string; to?: string } = {},
): Promise<string> {
  const params: unknown[] = [cashLedgerAccountId]
  const clauses = ['line.account_id = $1', "entry.status = 'posted'"]

  if (filters.before) {
    params.push(filters.before)
    clauses.push(`entry.booked_on < $${params.length}`)
  }

  if (filters.from) {
    params.push(filters.from)
    clauses.push(`entry.booked_on >= $${params.length}`)
  }

  if (filters.to) {
    params.push(filters.to)
    clauses.push(`entry.booked_on <= $${params.length}`)
  }

  const rows = await manager.query<BalanceRow[]>(
    `SELECT COALESCE(SUM(line.debit - line.credit), 0)::text AS balance
       FROM finance.journal_lines line
       INNER JOIN finance.journal_entries entry ON entry.id = line.journal_entry_id
      WHERE ${clauses.join(' AND ')}`,
    params,
  )

  return rows[0]?.balance ?? '0'
}

export async function cashFlow(
  manager: EntityManager,
  cashLedgerAccountId: string,
  from: string,
  to: string,
): Promise<{ inflows: string; outflows: string; net: string; movements: number }> {
  const rows = await manager.query<CashFlowRow[]>(
    `SELECT COALESCE(SUM(line.debit), 0)::text AS inflows,
            COALESCE(SUM(line.credit), 0)::text AS outflows,
            COUNT(DISTINCT entry.id)::text AS movements
       FROM finance.journal_lines line
       INNER JOIN finance.journal_entries entry ON entry.id = line.journal_entry_id
      WHERE line.account_id = $1
        AND entry.status = 'posted'
        AND entry.booked_on BETWEEN $2 AND $3`,
    [cashLedgerAccountId, from, to],
  )

  const inflows = rows[0]?.inflows ?? '0'
  const outflows = rows[0]?.outflows ?? '0'

  return {
    inflows,
    outflows,
    net: centsToMoney(moneyToCents(inflows) - moneyToCents(outflows)),
    movements: Number(rows[0]?.movements ?? 0),
  }
}

export async function accountBalances(
  manager: EntityManager,
  fundId: string,
): Promise<Array<{
  id: string
  code: string
  name: string
  accountClass: string
  normalSide: string
  balance: string
}>> {
  const rows = await manager.query<
    Array<{
      id: string
      code: string
      name: string
      account_class: string
      normal_side: string
      balance: string
    }>
  >(
    `SELECT account.id,
            account.code,
            account.name,
            account.account_class,
            account.normal_side,
            COALESCE(SUM(
              CASE
                WHEN entry.status = 'posted' THEN
                  CASE
                    WHEN account.normal_side = 'debit' THEN line.debit - line.credit
                    ELSE line.credit - line.debit
                  END
                ELSE 0
              END
            ), 0)::text AS balance
       FROM finance.ledger_accounts account
       LEFT JOIN finance.journal_lines line ON line.account_id = account.id
       LEFT JOIN finance.journal_entries entry ON entry.id = line.journal_entry_id
      WHERE account.fund_id = $1
      GROUP BY account.id, account.code, account.name, account.account_class, account.normal_side
      ORDER BY account.code`,
    [fundId],
  )

  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    name: row.name,
    accountClass: row.account_class,
    normalSide: row.normal_side,
    balance: row.balance,
  }))
}

export async function nextEntryNumber(
  manager: EntityManager,
  fundId: string,
  fundCode: string,
): Promise<string> {
  const rows = await manager.query<Array<{ sequence: number }>>(
    `SELECT COALESCE(MAX((substring(entry_number from '([0-9]+)$'))::int), 0) AS sequence
       FROM finance.journal_entries
      WHERE fund_id = $1`,
    [fundId],
  )

  const next = Number(rows[0]?.sequence ?? 0) + 1
  return `JE-${fundCode.toUpperCase()}-${String(next).padStart(6, '0')}`
}

export async function nextReceiptNumber(
  manager: EntityManager,
  associationId: string,
): Promise<string> {
  const rows = await manager.query<Array<{ sequence: number }>>(
    `SELECT COALESCE(MAX((substring(receipt_number from '([0-9]{1,9})$'))::bigint), 0) AS sequence
       FROM finance.payment_receipts
      WHERE association_id = $1`,
    [associationId],
  )

  const next = Number(rows[0]?.sequence ?? 0) + 1
  // Los comprobantes históricos RC-... se conservan; las nuevas operaciones
  // usan el prefijo COM- exigido por el contrato de cuentas SEPS.
  return `COM-${new Date().getUTCFullYear()}-${String(next).padStart(6, '0')}`
}

export async function createJournalEntry(
  manager: EntityManager,
  input: CreateJournalEntryInput,
): Promise<{ entry: JournalEntry; lines: JournalLine[] }> {
  if (input.lines.length < 2) {
    throw new AppError(500, 'UNBALANCED_ENTRY', 'Un asiento requiere al menos dos líneas.')
  }

  let totalDebit = 0
  let totalCredit = 0

  for (const line of input.lines) {
    if (line.debitCents < 0 || line.creditCents < 0) {
      throw new AppError(500, 'INVALID_ENTRY_LINE', 'Las líneas no pueden tener montos negativos.')
    }

    if ((line.debitCents > 0) === (line.creditCents > 0)) {
      throw new AppError(
        500,
        'INVALID_ENTRY_LINE',
        'Cada línea debe tener exactamente un débito o un crédito positivo.',
      )
    }

    totalDebit += line.debitCents
    totalCredit += line.creditCents
  }

  if (totalDebit !== totalCredit) {
    throw new AppError(500, 'UNBALANCED_ENTRY', 'El asiento no está cuadrado (débitos ≠ créditos).')
  }

  const entry = await manager.save(
    manager.create(JournalEntry, {
      fundId: input.fundId,
      entryNumber: input.entryNumber,
      bookedOn: input.bookedOn,
      description: input.description,
      sourceType: input.sourceType,
      sourceId: input.sourceId ?? null,
      status: input.status ?? FinanceJournalStatus.POSTED,
      reversalOfId: input.reversalOfId ?? null,
      createdBy: input.createdBy,
      postedBy: input.postedBy,
      postedAt: new Date(),
    }),
  )

  const lines: JournalLine[] = []

  for (const spec of input.lines) {
    const line = await manager.save(
      manager.create(JournalLine, {
        journalEntryId: entry.id,
        accountId: spec.accountId,
        memberId: spec.memberId ?? null,
        loanId: spec.loanId ?? null,
        debit: centsToMoney(spec.debitCents),
        credit: centsToMoney(spec.creditCents),
        lineNote: spec.note ?? null,
      }),
    )

    lines.push(line)
  }

  return { entry, lines }
}

export async function isPeriodClosed(
  manager: EntityManager,
  fundId: string,
  periodKey: string,
): Promise<boolean> {
  const rows = await manager.query<Array<{ closed: boolean }>>(
    `SELECT EXISTS(
       SELECT 1 FROM finance.period_closings
        WHERE fund_id = $1 AND period_key = $2 AND status = 'closed'
     ) AS closed`,
    [fundId, periodKey],
  )

  return rows[0]?.closed === true
}

export async function assertPeriodOpen(
  manager: EntityManager,
  fundId: string,
  bookedOn: string,
): Promise<void> {
  const periodKey = periodOfDate(bookedOn)

  if (await isPeriodClosed(manager, fundId, periodKey)) {
    throw new AppError(
      409,
      'PERIOD_CLOSED',
      `El período ${periodKey} está cerrado para este fondo.`,
    )
  }
}

export async function memberBalancesByType(
  manager: EntityManager,
  memberId: string,
): Promise<Record<SavingsAccountType, string>> {
  const rows = await manager.query<
    Array<{ account_type: SavingsAccountType; balance: string }>
  >(
    `SELECT account.account_type,
            COALESCE(SUM(entry.signed_amount), 0)::text AS balance
       FROM savings.member_savings_accounts account
       LEFT JOIN savings.savings_entries entry
         ON entry.savings_account_id = account.id
      WHERE account.member_id = $1
      GROUP BY account.account_type`,
    [memberId],
  )

  const balances: Record<SavingsAccountType, string> = {
    contribution_certificate: '0.00',
    ordinary_savings: '0.00',
    voluntary_credit_fund: '0.00',
  }

  for (const row of rows) {
    if (row.account_type in balances) {
      balances[row.account_type] = row.balance
    }
  }

  return balances
}

export async function activeLoanPrincipalOutstanding(
  manager: EntityManager,
  memberId: string,
): Promise<string> {
  // El bloqueo por garantía cubre al deudor y a los garantes solidarios cuyo
  // préstamo sigue vigente. Así el garante tampoco puede retirar el saldo que
  // respalda la obligación mientras el crédito no esté cancelado.
  const rows = await manager.query<BalanceRow[]>(
    `WITH exposures AS (
       SELECT loan.id AS loan_id,
              loan.member_id AS member_id,
              loan.principal_outstanding AS amount
         FROM credit.loans loan
        WHERE loan.status IN ('active', 'overdue')

       UNION

       SELECT loan.id AS loan_id,
              guarantor_member.id AS member_id,
              loan.principal_outstanding AS amount
         FROM credit.loans loan
         INNER JOIN credit.application_guarantors guarantor
           ON guarantor.application_id = loan.application_id
         INNER JOIN core.members guarantor_member
           ON guarantor_member.person_id = guarantor.person_id
        WHERE loan.status IN ('active', 'overdue')
          AND COALESCE(guarantor.status, '') NOT IN ('rejected', 'cancelled')
     )
     SELECT COALESCE(SUM(amount), 0)::text AS balance
       FROM exposures
      WHERE member_id = $1`,
    [memberId],
  )

  return rows[0]?.balance ?? '0'
}

export type MemberLoanExposureBreakdown = {
  /** Capital pendiente de créditos donde el socio es el deudor. */
  own: string
  /** Capital pendiente de créditos donde el socio es garante solidario. */
  guarantor: string
  /** Exposición total considerada para el bloqueo por garantías. */
  total: string
}

/**
 * Desglose informativo del bloqueo por garantías. No modifica la regla de
 * bloqueo existente: la suma `own + guarantor` coincide exactamente con
 * `activeLoanPrincipalOutstanding` (un crédito del que el socio es deudor y
 * garante a la vez se cuenta una sola vez, igual que el `UNION` original).
 */
export async function memberLoanExposureBreakdown(
  manager: EntityManager,
  memberId: string,
): Promise<MemberLoanExposureBreakdown> {
  const rows = await manager.query<Array<{ own: string; guarantor: string }>>(
    `WITH own_loans AS (
       SELECT DISTINCT loan.id AS loan_id,
              loan.principal_outstanding AS amount
         FROM credit.loans loan
        WHERE loan.member_id = $1
          AND loan.status IN ('active', 'overdue')
     ),
     guarantor_loans AS (
       SELECT DISTINCT loan.id AS loan_id,
              loan.principal_outstanding AS amount
         FROM credit.loans loan
         INNER JOIN credit.application_guarantors guarantor
           ON guarantor.application_id = loan.application_id
         INNER JOIN core.members guarantor_member
           ON guarantor_member.person_id = guarantor.person_id
        WHERE guarantor_member.id = $1
          AND loan.member_id <> $1
          AND loan.status IN ('active', 'overdue')
          AND COALESCE(guarantor.status, '') NOT IN ('rejected', 'cancelled')
     )
     SELECT COALESCE((SELECT SUM(amount) FROM own_loans), 0)::text AS own,
            COALESCE((SELECT SUM(amount) FROM guarantor_loans), 0)::text AS guarantor`,
    [memberId],
  )

  const ownCents = Math.max(moneyToCents(rows[0]?.own ?? '0'), 0)
  const guarantorCents = Math.max(moneyToCents(rows[0]?.guarantor ?? '0'), 0)

  return {
    own: centsToMoney(ownCents),
    guarantor: centsToMoney(guarantorCents),
    total: centsToMoney(ownCents + guarantorCents),
  }
}

/**
 * Saldos por cuenta y bloqueo dinámico por créditos activos.
 *
 * Mientras exista capital pendiente de un crédito activo, se bloquea primero
 * el fondo voluntario, luego el ahorro ordinario y por último los certificados.
 * Así el socio no puede retirar los fondos que respaldan su deuda vigente.
 */
export async function memberFundBalances(
  manager: EntityManager,
  memberId: string,
): Promise<MemberFundBalances> {
  const [byType, outstanding] = await Promise.all([
    memberBalancesByType(manager, memberId),
    activeLoanPrincipalOutstanding(manager, memberId),
  ])

  const balances: Record<SavingsAccountType, number> = {
    contribution_certificate: Math.max(
      moneyToCents(byType.contribution_certificate),
      0,
    ),
    ordinary_savings: Math.max(moneyToCents(byType.ordinary_savings), 0),
    voluntary_credit_fund: Math.max(
      moneyToCents(byType.voluntary_credit_fund),
      0,
    ),
  }

  let remainingBlock = Math.max(moneyToCents(outstanding), 0)
  const blocked: Record<SavingsAccountType, number> = {
    contribution_certificate: 0,
    ordinary_savings: 0,
    voluntary_credit_fund: 0,
  }

  for (const type of SAVINGS_COLLATERAL_PRIORITY) {
    if (remainingBlock <= 0) break

    const amount = Math.min(balances[type], remainingBlock)
    blocked[type] = amount
    remainingBlock -= amount
  }

  const totalCents =
    balances.contribution_certificate +
    balances.ordinary_savings +
    balances.voluntary_credit_fund
  const blockedCents =
    blocked.contribution_certificate +
    blocked.ordinary_savings +
    blocked.voluntary_credit_fund
  const certificateCents = balances.contribution_certificate - blocked.contribution_certificate
  const ordinaryCents = balances.ordinary_savings - blocked.ordinary_savings
  const voluntaryCents = balances.voluntary_credit_fund - blocked.voluntary_credit_fund

  return {
    certificates: centsToMoney(balances.contribution_certificate),
    ordinary: centsToMoney(balances.ordinary_savings),
    voluntary: centsToMoney(balances.voluntary_credit_fund),
    total: centsToMoney(totalCents),
    blocked: centsToMoney(blockedCents),
    activeLoanOutstanding: centsToMoney(moneyToCents(outstanding)),
    blockedByType: {
      contribution_certificate: centsToMoney(blocked.contribution_certificate),
      ordinary_savings: centsToMoney(blocked.ordinary_savings),
      voluntary_credit_fund: centsToMoney(blocked.voluntary_credit_fund),
    },
    available: {
      contribution_certificate: centsToMoney(Math.max(certificateCents, 0)),
      ordinary_savings: centsToMoney(Math.max(ordinaryCents, 0)),
      voluntary_credit_fund: centsToMoney(Math.max(voluntaryCents, 0)),
      total: centsToMoney(
        Math.max(certificateCents, 0) +
          Math.max(ordinaryCents, 0) +
          Math.max(voluntaryCents, 0),
      ),
    },
  }
}

/**
 * Saldo disponible para respaldar crédito o retiros ordinarios. Excluye los
 * fondos bloqueados por capital pendiente de créditos activos.
 */
export async function memberSavingsBalance(
  manager: EntityManager,
  memberId: string,
): Promise<string> {
  const balances = await memberFundBalances(manager, memberId)
  return balances.available.total
}

export async function memberBalanceForType(
  manager: EntityManager,
  memberId: string,
  accountType: SavingsAccountType,
): Promise<{ balance: string; blocked: string; available: string }> {
  const balances = await memberFundBalances(manager, memberId)

  return {
    balance:
      accountType === 'contribution_certificate'
        ? balances.certificates
        : accountType === 'ordinary_savings'
          ? balances.ordinary
          : balances.voluntary,
    blocked: balances.blockedByType[accountType],
    available: balances.available[accountType],
  }
}

export async function lockMemberSavingsAccount(
  manager: EntityManager,
  memberId: string,
  accountType: SavingsAccountType = 'ordinary_savings',
): Promise<string | null> {
  const rows = await manager.query<Array<{ id: string }>>(
    `SELECT id
       FROM savings.member_savings_accounts
      WHERE member_id = $1
        AND account_type = $2
        AND status = 'active'
      ORDER BY opened_on DESC
      LIMIT 1
      FOR UPDATE`,
    [memberId, accountType],
  )

  return rows[0]?.id ?? null
}

export async function beginIdempotency(
  manager: EntityManager,
  input: {
    associationId: string
    actorUserId: string | null
    operation: string
    key: string | null | undefined
    request: unknown
  },
): Promise<IdempotencyReservation> {
  const key = input.key?.trim()

  if (!key) return { record: null, existingResourceId: null }

  const keyHmac = hmacHex(key)
  const requestHmac = sha256Hex(stableStringify(input.request))
  const now = new Date()

  const existing = await manager.findOne(IdempotencyRequest, {
    where: {
      associationId: input.associationId,
      operation: input.operation,
      keyHmac,
    },
    lock: { mode: 'pessimistic_write' },
  })

  if (existing) {
    if (existing.expiresAt.getTime() <= now.getTime()) {
      await manager.delete(IdempotencyRequest, { id: existing.id })
    } else {
      if (existing.requestHmac !== requestHmac) {
        throw new AppError(
          409,
          'IDEMPOTENCY_KEY_REUSED',
          'La Idempotency-Key ya fue utilizada con un cuerpo de solicitud diferente.',
        )
      }

      if (existing.status === 'completed' && existing.resultResourceId) {
        return { record: existing, existingResourceId: existing.resultResourceId }
      }

      if (existing.status === 'processing') {
        throw new AppError(
          409,
          'IDEMPOTENCY_IN_PROGRESS',
          'La operación con esta Idempotency-Key todavía está en proceso.',
        )
      }

      throw new AppError(
        409,
        'IDEMPOTENCY_KEY_USED',
        'La Idempotency-Key ya fue utilizada por una operación fallida o expirada.',
      )
    }
  }

  const record = await manager.save(
    manager.create(IdempotencyRequest, {
      associationId: input.associationId,
      actorUserId: input.actorUserId,
      operation: input.operation,
      keyHmac,
      requestHmac,
      status: 'processing',
      resultResourceId: null,
      responseStatus: null,
      finishedAt: null,
      expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    }),
  )

  return { record, existingResourceId: null }
}

export async function completeIdempotency(
  manager: EntityManager,
  record: IdempotencyRequest | null,
  resourceId: string | null,
  responseStatus: number,
): Promise<void> {
  if (!record) return

  record.status = 'completed'
  record.resultResourceId = resourceId
  record.responseStatus = responseStatus
  record.finishedAt = new Date()

  await manager.save(record)
}

export function defaultBookedOn(value?: string): string {
  return value ?? todayIso()
}
