import type { EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  ContributionDue,
  ContributionPlan,
  Member,
  MemberSavingsAccount,
  PaymentReceipt,
  SavingsEntry,
} from '../../entities'
import {
  CoreMemberStatus,
  FinancePaymentStatus,
  SavingsDueStatus,
} from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { auditService } from '../audit/audit.service'
import type { AuditContext } from '../audit/audit.context'
import { configurationService } from '../configuration/configuration.service'
import {
  accountBalances,
  assertPeriodOpen,
  beginIdempotency,
  cashBalance,
  cashFlow,
  completeIdempotency,
  createJournalEntry,
  defaultBookedOn,
  getFundAccounts,
  getFundForRead,
  getFundForUpdate,
  lockAssociation,
  memberBalanceForType,
  nextEntryNumber,
  nextReceiptNumber,
  type FundAccountSet,
} from '../finance/ledger.service'
import {
  centsToMoney,
  currentPeriod,
  medioPagoFor,
  moneyToCents,
  periodBounds,
  todayIso,
  type FundCode,
  type PaymentMethod,
  type TreasuryMovementType,
} from '../finance/finance.constants'
import type {
  CreateTreasuryMovementInput,
  FundMovementsQuery,
  LedgerQuery,
  TreasurySummaryQuery,
} from './treasury.schema'

type FundRow = {
  id: string
  code: string
  name: string
  fund_kind: string
  currency: string
  restricted: boolean
  active: boolean
}

type MovementCountRow = {
  count: string
  last_at: Date | string | null
}

type MemberRow = {
  id: string
  member_code: string
  status: CoreMemberStatus
}

type EntryRow = {
  id: string
  entry_number: string
  booked_on: string
  description: string
  source_type: string
  source_id: string | null
  status: string
  created_at: Date | string
  posted_at: Date | string | null
  created_by: string
  fund_id: string
  fund_code: string
  fund_name: string
}

type LineRow = {
  id: string
  journal_entry_id: string
  account_id: string
  account_code: string
  account_name: string
  account_class: string
  normal_side: string
  member_id: string | null
  member_code: string | null
  given_names: string | null
  family_names: string | null
  debit: string
  credit: string
  line_note: string | null
}

type LedgerSummaryRow = {
  debits: string
  credits: string
  entries: string
}

export type FundMovementLineDto = {
  id: string
  accountId: string
  accountCode: string
  accountName: string
  accountClass: string
  member: {
    id: string
    memberCode: string
    name: string
  } | null
  debit: string
  credit: string
  note: string | null
}

export type FundMovementDto = {
  id: string
  entryNumber: string
  bookedOn: string
  description: string
  sourceType: string
  sourceId: string | null
  status: string
  createdAt: string
  postedAt: string | null
  createdBy: string
  cashEffect: string
  lines: FundMovementLineDto[]
}

export type FundListItemDto = {
  id: string
  code: string
  name: string
  fundKind: string
  currency: string
  restricted: boolean
  active: boolean
  balance: string
  cashBalance: string
  ledgerNet: string
  memberBalance: string | null
  movementCount: number
  lastMovementAt: string | null
  cashAccount: {
    id: string
    name: string
    kind: string
    ledgerAccountId: string
  }
  accounts: Array<{
    id: string
    code: string
    name: string
    accountClass: string
    normalSide: string
    balance: string
  }>
}

export type FundListResult = {
  data: FundListItemDto[]
  totals: {
    funds: number
    cashBalance: string
    memberSavings: string
  }
}

export type FundMovementsResult = {
  fund: {
    id: string
    code: string
    name: string
    currency: string
  }
  data: FundMovementDto[]
  meta: { page: number; limit: number; total: number; totalPages: number }
  summary: {
    inflows: string
    outflows: string
    net: string
    movements: number
    from: string | null
    to: string | null
  }
}

export type TreasurySummaryResult = {
  period: string
  from: string
  to: string
  data: Array<{
    fundId: string
    code: string
    name: string
    currency: string
    restricted: boolean
    openingBalance: string
    inflows: string
    outflows: string
    net: string
    closingBalance: string
    memberBalance: string | null
    movements: number
    closingStatus: string | null
  }>
  totals: {
    openingBalance: string
    inflows: string
    outflows: string
    net: string
    closingBalance: string
    memberSavings: string
  }
}

export type LedgerResult = {
  data: Array<FundMovementDto & { fund: { id: string; code: string; name: string } }>
  meta: { page: number; limit: number; total: number; totalPages: number }
  summary: {
    debits: string
    credits: string
    entries: number
  }
}

export type RecordMovementResult = {
  movement: FundMovementDto
  created: boolean
  receiptId: string | null
}

function isoDateTime(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null

  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function dateOnly(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function money(value: unknown): string {
  return centsToMoney(moneyToCents(value as string | number | null | undefined))
}

function memberName(row: LineRow): string | null {
  if (!row.member_id) return null
  return `${row.given_names ?? ''} ${row.family_names ?? ''}`.trim()
}

function lineDto(row: LineRow): FundMovementLineDto {
  return {
    id: row.id,
    accountId: row.account_id,
    accountCode: row.account_code,
    accountName: row.account_name,
    accountClass: row.account_class,
    member: row.member_id
      ? {
          id: row.member_id,
          memberCode: row.member_code ?? '',
          name: memberName(row) ?? '',
        }
      : null,
    debit: money(row.debit),
    credit: money(row.credit),
    note: row.line_note,
  }
}

class TreasuryService {
  async listFunds(associationId: string): Promise<FundListResult> {
    const fundRows = await AppDataSource.query<FundRow[]>(
      `SELECT id, code, name, fund_kind, currency, restricted, active
         FROM finance.funds
        WHERE association_id = $1
        ORDER BY code`,
      [associationId],
    )

    const data: FundListItemDto[] = []

    for (const row of fundRows) {
      const fund = await getFundForRead(AppDataSource.manager, associationId, row.code)
      const accounts = await getFundAccounts(AppDataSource.manager, fund)
      const [balances, cash, memberBalance, counts] = await Promise.all([
        accountBalances(AppDataSource.manager, fund.id),
        cashBalance(AppDataSource.manager, accounts.cash.id),
        fund.code === 'savings'
          ? this.associationMemberSavings(associationId)
          : Promise.resolve('0'),
        AppDataSource.query<MovementCountRow[]>(
          `SELECT COUNT(*)::text AS count, MAX(created_at) AS last_at
             FROM finance.journal_entries
            WHERE fund_id = $1 AND status = 'posted'`,
          [fund.id],
        ),
      ])

      const ledgerNetCents = balances.reduce(
        (sum, account) => sum + moneyToCents(account.balance),
        0,
      )

      data.push({
        id: fund.id,
        code: fund.code,
        name: fund.name,
        fundKind: fund.fundKind,
        currency: fund.currency,
        restricted: fund.restricted,
        active: fund.active,
        balance: money(cash),
        cashBalance: money(cash),
        ledgerNet: centsToMoney(ledgerNetCents),
        memberBalance: fund.code === 'savings' ? money(memberBalance) : null,
        movementCount: Number(counts[0]?.count ?? 0),
        lastMovementAt: isoDateTime(counts[0]?.last_at),
        cashAccount: {
          id: accounts.cashAccount.id,
          name: accounts.cashAccount.name,
          kind: accounts.cashAccount.cashAccountKind,
          ledgerAccountId: accounts.cash.id,
        },
        accounts: balances,
      })
    }

    const totalCashCents = data.reduce((sum, fund) => sum + moneyToCents(fund.cashBalance), 0)

    return {
      data,
      totals: {
        funds: data.length,
        cashBalance: centsToMoney(totalCashCents),
        memberSavings: data.find((fund) => fund.code === 'savings')?.memberBalance ?? '0.00',
      },
    }
  }

  async getFundMovements(
    associationId: string,
    fundCode: string,
    query: FundMovementsQuery,
  ): Promise<FundMovementsResult> {
    const fund = await getFundForRead(AppDataSource.manager, associationId, fundCode)
    const accounts = await getFundAccounts(AppDataSource.manager, fund)

    const params: unknown[] = [fund.id]
    const filters = ['entry.fund_id = $1', "entry.status = 'posted'"]

    if (query.from) {
      params.push(query.from)
      filters.push(`entry.booked_on >= $${params.length}`)
    }

    if (query.to) {
      params.push(query.to)
      filters.push(`entry.booked_on <= $${params.length}`)
    }

    if (query.sourceType) {
      params.push(query.sourceType)
      filters.push(`entry.source_type = $${params.length}`)
    }

    const where = filters.join(' AND ')

    const [countRows, summaryRows, entryRows] = await Promise.all([
      AppDataSource.query<Array<{ total: string }>>(
        `SELECT COUNT(*)::text AS total
           FROM finance.journal_entries entry
          WHERE ${where}`,
        params,
      ),
      AppDataSource.query<
        Array<{ inflows: string; outflows: string; movements: string }>
      >(
        `SELECT COALESCE(SUM(line.debit), 0)::text AS inflows,
                COALESCE(SUM(line.credit), 0)::text AS outflows,
                COUNT(DISTINCT entry.id)::text AS movements
           FROM finance.journal_entries entry
           LEFT JOIN finance.journal_lines line
             ON line.journal_entry_id = entry.id AND line.account_id = $${params.length + 1}
          WHERE ${where}`,
        [...params, accounts.cash.id],
      ),
      AppDataSource.query<EntryRow[]>(
        `SELECT entry.id,
                entry.entry_number,
                entry.booked_on,
                entry.description,
                entry.source_type,
                entry.source_id,
                entry.status,
                entry.created_at,
                entry.posted_at,
                entry.created_by,
                fund.id AS fund_id,
                fund.code AS fund_code,
                fund.name AS fund_name
           FROM finance.journal_entries entry
           INNER JOIN finance.funds fund ON fund.id = entry.fund_id
          WHERE ${where}
          ORDER BY entry.booked_on DESC, entry.created_at DESC, entry.entry_number DESC
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, query.limit, (query.page - 1) * query.limit],
      ),
    ])

    const linesByEntry = await this.linesForEntries(entryRows.map((entry) => entry.id))
    const total = Number(countRows[0]?.total ?? 0)
    const summary = summaryRows[0] ?? { inflows: '0', outflows: '0', movements: '0' }

    return {
      fund: {
        id: fund.id,
        code: fund.code,
        name: fund.name,
        currency: fund.currency,
      },
      data: entryRows.map((entry) =>
        this.movementDto(entry, linesByEntry.get(entry.id) ?? [], accounts.cash.id),
      ),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
      summary: {
        inflows: money(summary.inflows),
        outflows: money(summary.outflows),
        net: centsToMoney(moneyToCents(summary.inflows) - moneyToCents(summary.outflows)),
        movements: Number(summary.movements ?? 0),
        from: query.from ?? null,
        to: query.to ?? null,
      },
    }
  }

  async getTreasurySummary(
    associationId: string,
    query: TreasurySummaryQuery,
  ): Promise<TreasurySummaryResult> {
    const period = query.period ?? currentPeriod()
    const { start, end } = periodBounds(period)

    const fundRows = await AppDataSource.query<FundRow[]>(
      `SELECT id, code, name, fund_kind, currency, restricted, active
         FROM finance.funds
        WHERE association_id = $1
        ORDER BY code`,
      [associationId],
    )

    const data: TreasurySummaryResult['data'] = []

    for (const row of fundRows) {
      const fund = await getFundForRead(AppDataSource.manager, associationId, row.code)
      const accounts = await getFundAccounts(AppDataSource.manager, fund)
      const [opening, flow, memberBalance, closings] = await Promise.all([
        cashBalance(AppDataSource.manager, accounts.cash.id, { before: start }),
        cashFlow(AppDataSource.manager, accounts.cash.id, start, end),
        fund.code === 'savings'
          ? this.associationMemberSavings(associationId)
          : Promise.resolve('0'),
        AppDataSource.query<Array<{ status: string }>>(
          `SELECT status
             FROM finance.period_closings
            WHERE fund_id = $1 AND period_key = $2
            LIMIT 1`,
          [fund.id, period],
        ),
      ])

      const closingCents =
        moneyToCents(opening) + moneyToCents(flow.inflows) - moneyToCents(flow.outflows)

      data.push({
        fundId: fund.id,
        code: fund.code,
        name: fund.name,
        currency: fund.currency,
        restricted: fund.restricted,
        openingBalance: money(opening),
        inflows: money(flow.inflows),
        outflows: money(flow.outflows),
        net: flow.net,
        closingBalance: centsToMoney(closingCents),
        memberBalance: fund.code === 'savings' ? money(memberBalance) : null,
        movements: flow.movements,
        closingStatus: closings[0]?.status ?? null,
      })
    }

    const sum = (key: 'openingBalance' | 'inflows' | 'outflows' | 'closingBalance') =>
      centsToMoney(data.reduce((total, fund) => total + moneyToCents(fund[key]), 0))

    return {
      period,
      from: start,
      to: end,
      data,
      totals: {
        openingBalance: sum('openingBalance'),
        inflows: sum('inflows'),
        outflows: sum('outflows'),
        net: centsToMoney(
          data.reduce((total, fund) => total + moneyToCents(fund.net), 0),
        ),
        closingBalance: sum('closingBalance'),
        memberSavings: data.find((fund) => fund.code === 'savings')?.memberBalance ?? '0.00',
      },
    }
  }

  async listLedger(
    associationId: string,
    query: LedgerQuery,
  ): Promise<LedgerResult> {
    const params: unknown[] = [associationId]
    const filters = ['fund.association_id = $1']

    if (query.fund) {
      params.push(query.fund)
      filters.push(`fund.code = $${params.length}`)
    }

    if (query.from) {
      params.push(query.from)
      filters.push(`entry.booked_on >= $${params.length}`)
    }

    if (query.to) {
      params.push(query.to)
      filters.push(`entry.booked_on <= $${params.length}`)
    }

    if (query.sourceType) {
      params.push(query.sourceType)
      filters.push(`entry.source_type = $${params.length}`)
    }

    if (query.memberId) {
      params.push(query.memberId)
      filters.push(
        `EXISTS (
          SELECT 1 FROM finance.journal_lines member_line
           WHERE member_line.journal_entry_id = entry.id
             AND member_line.member_id = $${params.length}
        )`,
      )
    }

    if (query.accountCode) {
      params.push(query.accountCode)
      filters.push(
        `EXISTS (
          SELECT 1
            FROM finance.journal_lines account_line
            INNER JOIN finance.ledger_accounts account
              ON account.id = account_line.account_id
           WHERE account_line.journal_entry_id = entry.id
             AND account.code = $${params.length}
        )`,
      )
    }

    const where = filters.join(' AND ')
    const order = query.sort === 'bookedOn:asc' ? 'ASC' : 'DESC'

    const [countRows, summaryRows, entryRows] = await Promise.all([
      AppDataSource.query<Array<{ total: string }>>(
        `SELECT COUNT(*)::text AS total
           FROM finance.journal_entries entry
           INNER JOIN finance.funds fund ON fund.id = entry.fund_id
          WHERE ${where}`,
        params,
      ),
      AppDataSource.query<LedgerSummaryRow[]>(
        `SELECT COALESCE(SUM(line.debit), 0)::text AS debits,
                COALESCE(SUM(line.credit), 0)::text AS credits,
                COUNT(DISTINCT entry.id)::text AS entries
           FROM finance.journal_entries entry
           INNER JOIN finance.funds fund ON fund.id = entry.fund_id
           INNER JOIN finance.journal_lines line ON line.journal_entry_id = entry.id
          WHERE ${where}`,
        params,
      ),
      AppDataSource.query<EntryRow[]>(
        `SELECT entry.id,
                entry.entry_number,
                entry.booked_on,
                entry.description,
                entry.source_type,
                entry.source_id,
                entry.status,
                entry.created_at,
                entry.posted_at,
                entry.created_by,
                fund.id AS fund_id,
                fund.code AS fund_code,
                fund.name AS fund_name
           FROM finance.journal_entries entry
           INNER JOIN finance.funds fund ON fund.id = entry.fund_id
          WHERE ${where}
          ORDER BY entry.booked_on ${order}, entry.created_at ${order}, entry.entry_number ${order}
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, query.limit, (query.page - 1) * query.limit],
      ),
    ])

    const linesByEntry = await this.linesForEntries(entryRows.map((entry) => entry.id))
    const total = Number(countRows[0]?.total ?? 0)
    const summary = summaryRows[0] ?? { debits: '0', credits: '0', entries: '0' }

    return {
      data: entryRows.map((entry) => ({
        ...this.movementDto(entry, linesByEntry.get(entry.id) ?? [], null),
        fund: { id: entry.fund_id, code: entry.fund_code, name: entry.fund_name },
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
      summary: {
        debits: money(summary.debits),
        credits: money(summary.credits),
        entries: Number(summary.entries ?? 0),
      },
    }
  }

  async getLedgerEntry(associationId: string, entryId: string): Promise<FundMovementDto> {
    const rows = await AppDataSource.query<EntryRow[]>(
      `SELECT entry.id,
              entry.entry_number,
              entry.booked_on,
              entry.description,
              entry.source_type,
              entry.source_id,
              entry.status,
              entry.created_at,
              entry.posted_at,
              entry.created_by,
              fund.id AS fund_id,
              fund.code AS fund_code,
              fund.name AS fund_name
         FROM finance.journal_entries entry
         INNER JOIN finance.funds fund ON fund.id = entry.fund_id
        WHERE entry.id = $1 AND fund.association_id = $2`,
      [entryId, associationId],
    )

    const entry = rows[0]

    if (!entry) {
      throw new AppError(404, 'LEDGER_ENTRY_NOT_FOUND', 'El asiento no existe en esta organización.')
    }

    const linesByEntry = await this.linesForEntries([entry.id])
    const fund = await getFundForRead(AppDataSource.manager, associationId, entry.fund_code)
    const accounts = await getFundAccounts(AppDataSource.manager, fund)

    return this.movementDto(entry, linesByEntry.get(entry.id) ?? [], accounts.cash.id)
  }

  async recordMovement(
    associationId: string,
    input: CreateTreasuryMovementInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ): Promise<RecordMovementResult> {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const reservation = await beginIdempotency(manager, {
        associationId,
        actorUserId: context.actorUserId,
        operation: 'treasury.movement.create',
        key: idempotencyKey ?? input.idempotencyKey,
        request: {
          fund: input.fund,
          type: input.type,
          amount: input.amount,
          description: input.description,
          memberId: input.memberId ?? null,
          occurredAt: input.occurredAt ?? null,
          method: input.method,
          externalReference: input.externalReference ?? null,
          note: input.note ?? null,
        },
      })

      if (reservation.existingResourceId) {
        return { entryId: reservation.existingResourceId, created: false }
      }

      const fund = await getFundForUpdate(manager, associationId, input.fund)
      const accounts = await getFundAccounts(manager, fund)
      const amountCents = moneyToCents(input.amount)
      const bookedOn = defaultBookedOn(input.occurredAt)

      await assertPeriodOpen(manager, fund.id, bookedOn)

      const isInflow = input.type === 'deposit' || input.type === 'income'
      const isMemberMovement = Boolean(input.memberId)

      // Regla de negocio: los ahorros del socio solo se retiran durante el mes
      // de cierre anual configurado (diciembre por defecto). Si no retira, el
      // saldo permanece en la cuenta y continúa acumulándose sin penalización.
      if (input.fund === 'savings' && input.type === 'withdrawal' && input.memberId) {
        const configuration = await configurationService.getOrCreate(manager, associationId)
        const closingMonth = Number(configuration.mesCierreAnual)
        const bookedMonth = Number(bookedOn.slice(5, 7))

        if (bookedMonth !== closingMonth) {
          const monthName = new Intl.DateTimeFormat('es-EC', {
            month: 'long',
            timeZone: 'UTC',
          }).format(new Date(Date.UTC(2000, closingMonth - 1, 1)))

          throw new AppError(
            422,
            'SAVINGS_WITHDRAWAL_OUTSIDE_ANNUAL_CLOSE',
            `Los ahorros permanecen guardados hasta el cierre anual. Solo se pueden retirar en ${monthName}; tu saldo sigue acumulándose para el siguiente período sin penalización.`,
            [
              {
                field: 'occurredAt',
                message: `Mes de cierre configurado: ${closingMonth}. Fecha del retiro: ${bookedOn}.`,
              },
            ],
          )
        }
      }

      let member: Member | null = null
      let savingsAccount: MemberSavingsAccount | null = null
      let memberBalanceBefore = 0

      if (input.memberId) {
        if (fund.code !== 'savings') {
          throw new AppError(
            422,
            'MEMBER_MOVEMENT_REQUIRES_SAVINGS_FUND',
            'Los movimientos por socio solo se permiten en el fondo de ahorro.',
          )
        }

        if (input.type !== 'deposit' && input.type !== 'withdrawal') {
          throw new AppError(
            422,
            'MEMBER_MOVEMENT_NOT_ALLOWED',
            'Solo los depósitos y retiros admiten un socio asociado.',
          )
        }

        member = await manager.findOne(Member, {
          where: { id: input.memberId, associationId },
          lock: { mode: 'pessimistic_write' },
        })

        if (!member) {
          throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
        }

        if (
          member.status === CoreMemberStatus.WITHDRAWN ||
          member.status === CoreMemberStatus.DECEASED
        ) {
          throw new AppError(
            409,
            'MEMBER_NOT_ELIGIBLE_FOR_MOVEMENT',
            'El socio no está habilitado para movimientos de ahorro en su estado actual.',
            [{ field: 'memberId', message: `Estado actual: ${member.status}.` }],
          )
        }

        const plan = await this.activePlan(manager, associationId, todayIso())

        if (!plan) {
          throw new AppError(
            422,
            'NO_ACTIVE_CONTRIBUTION_PLAN',
            'No existe un plan de aportación activo para crear la cuenta de ahorro.',
          )
        }

        savingsAccount = await this.getOrCreateSavingsAccount(manager, member.id, plan)
        const availability = await memberBalanceForType(
          manager,
          member.id,
          'ordinary_savings',
        )
        memberBalanceBefore = moneyToCents(availability.balance)
      }

      const cashBefore = moneyToCents(await cashBalance(manager, accounts.cash.id))

      // Para retiros de un socio se valida primero su saldo (error más
      // específico) y después la caja del fondo.
      if (isMemberMovement && !isInflow && member) {
        const availability = await memberBalanceForType(
          manager,
          member.id,
          'ordinary_savings',
        )

        if (amountCents > moneyToCents(availability.available)) {
          throw new AppError(
            422,
            'INSUFFICIENT_MEMBER_BALANCE',
            'El saldo disponible del ahorro ordinario no es suficiente para este retiro o está comprometido como garantía de un crédito activo.',
            [
              {
                field: 'amount',
                message: `Disponible: ${availability.available}; bloqueado: ${availability.blocked}; saldo: ${availability.balance}; retiro: ${centsToMoney(amountCents)}.`,
              },
            ],
          )
        }
      }

      if (!isInflow && amountCents > cashBefore) {
        throw new AppError(
          422,
          'INSUFFICIENT_FUNDS',
          'El saldo de caja del fondo no es suficiente para este egreso.',
          [
            {
              field: 'amount',
              message: `Caja disponible: ${centsToMoney(cashBefore)}; egreso: ${centsToMoney(amountCents)}.`,
            },
          ],
        )
      }

      const appliesMonthlyAdminFee =
        fund.code === 'savings' &&
        isInflow &&
        isMemberMovement &&
        Boolean(member) &&
        Boolean(accounts.memberSavings)
      let adminFeeCents = 0
      if (appliesMonthlyAdminFee) {
        const configuration = await configurationService.getOrCreate(manager, associationId)
        adminFeeCents = Math.min(
          amountCents,
          Math.max(
            moneyToCents(configuration.montoGastoAdministrativoAhorroMensual ?? '1.00'),
            0,
          ),
        )
      }
      const memberNetCents = amountCents - adminFeeCents

      const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
      const sourceType = this.sourceType(input.type, isMemberMovement)
      const description = input.memberId
        ? `${input.description} · ${member?.memberCode ?? input.memberId}`
        : input.description

      const lines = isInflow
        ? [
            {
              accountId: accounts.cash.id,
              memberId: input.memberId ?? null,
              debitCents: amountCents,
              creditCents: 0,
              note: input.note ?? input.description,
            },
            ...(isMemberMovement && accounts.memberSavings
              ? [
                  ...(memberNetCents > 0
                    ? [
                        {
                          accountId: accounts.memberSavings.id,
                          memberId: input.memberId ?? null,
                          debitCents: 0,
                          creditCents: memberNetCents,
                          note: input.note ?? input.description,
                        },
                      ]
                    : []),
                  ...(adminFeeCents > 0
                    ? [
                        {
                          accountId: accounts.income.id,
                          memberId: input.memberId ?? null,
                          debitCents: 0,
                          creditCents: adminFeeCents,
                          note: `Gasto Administrativo Ahorro Mensual · ${member?.memberCode ?? input.memberId}`,
                        },
                      ]
                    : []),
                ]
              : [
                  {
                    accountId: accounts.income.id,
                    memberId: null,
                    debitCents: 0,
                    creditCents: amountCents,
                    note: input.note ?? input.description,
                  },
                ]),
          ]
        : [
            isMemberMovement && accounts.memberSavings
              ? {
                  accountId: accounts.memberSavings.id,
                  memberId: input.memberId ?? null,
                  debitCents: amountCents,
                  creditCents: 0,
                  note: input.note ?? input.description,
                }
              : {
                  accountId: accounts.expense.id,
                  memberId: null,
                  debitCents: amountCents,
                  creditCents: 0,
                  note: input.note ?? input.description,
                },
            {
              accountId: accounts.cash.id,
              memberId: input.memberId ?? null,
              debitCents: 0,
              creditCents: amountCents,
              note: input.note ?? input.description,
            },
          ]

      const { entry, lines: savedLines } = await createJournalEntry(manager, {
        fundId: fund.id,
        entryNumber,
        bookedOn,
        description,
        sourceType,
        sourceId: null,
        createdBy: context.actorUserId ?? member?.id ?? accounts.cash.id,
        postedBy: context.actorUserId ?? member?.id ?? accounts.cash.id,
        lines,
      })

      let receiptId: string | null = null
      let receiptNumber: string | null = null

      if (member && savingsAccount) {
        receiptNumber = await nextReceiptNumber(manager, associationId)
        const receipt = await manager.save(
          manager.create(PaymentReceipt, {
            associationId,
            fundId: fund.id,
            memberId: member.id,
            receiptNumber,
            paymentKind: isInflow ? 'savings_deposit' : 'savings_withdrawal',
            grossAmount: centsToMoney(amountCents),
            paymentMethod: input.method,
            medioPago: medioPagoFor(input.method),
            capitalAmount: centsToMoney(isInflow ? memberNetCents : amountCents),
            interestAmount: '0.00',
            penaltyAmount: '0.00',
            adminFeeAmount: centsToMoney(adminFeeCents),
            externalReference: input.externalReference ?? null,
            receivedOn: bookedOn,
            status: FinancePaymentStatus.CONFIRMED,
            receivedBy: context.actorUserId,
            confirmedBy: context.actorUserId,
            confirmedAt: new Date(),
            reversalOfId: null,
            journalEntryId: entry.id,
            idempotencyKeyHmac: null,
          }),
        )

        receiptId = receipt.id

        await manager.query(
          'UPDATE finance.journal_entries SET source_id = $1 WHERE id = $2',
          [receipt.id, entry.id],
        )

        const linkedLine = isInflow
          ? savedLines.find(
              (line) =>
                line.accountId === accounts.memberSavings?.id &&
                moneyToCents(line.credit) > 0,
            )
          : savedLines.find(
              (line) =>
                line.accountId === accounts.memberSavings?.id &&
                moneyToCents(line.debit) > 0,
            )

        await manager.save(
          manager.create(SavingsEntry, {
            savingsAccountId: savingsAccount.id,
            paymentAllocationId: null,
            journalLineId: linkedLine?.id ?? null,
            movementType: isInflow ? 'deposit' : 'withdrawal',
            signedAmount: centsToMoney(isInflow ? memberNetCents : -amountCents),
            valueDate: bookedOn,
            recognizedAt: new Date(),
            note: input.note ?? input.description,
          }),
        )

        // El deposito de Ahorro Mensual en el Fondo de la Caja (cuenta
        // ordinaria) tambien cancela la obligacion del periodo vigente.
        if (isInflow) {
          await this.syncContributionDueFromDeposit(
            manager,
            associationId,
            member.id,
            bookedOn,
            amountCents,
          )
        }
      }

      const cashAfter = cashBefore + (isInflow ? amountCents : -amountCents)
      const memberBalanceAfter = member
        ? memberBalanceBefore + (isInflow ? memberNetCents : -amountCents)
        : null

      await completeIdempotency(manager, reservation.record, entry.id, 201)

      return {
        entryId: entry.id,
        created: true,
        audit: {
          entryNumber,
          fundCode: fund.code,
          type: input.type,
          amount: centsToMoney(amountCents),
          adminFee: centsToMoney(adminFeeCents),
          memberNetAmount: centsToMoney(memberNetCents),
          description,
          cashBefore: centsToMoney(cashBefore),
          cashAfter: centsToMoney(cashAfter),
          memberId: member?.id ?? null,
          memberCode: member?.memberCode ?? null,
          memberBalanceBefore: member ? centsToMoney(memberBalanceBefore) : null,
          memberBalanceAfter: memberBalanceAfter === null ? null : centsToMoney(memberBalanceAfter),
          receiptId,
          receiptNumber,
        },
      }
    })

    if (result.created && 'audit' in result && result.audit) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'treasury.movement_recorded',
        entitySchema: 'finance',
        entityTable: 'journal_entries',
        entityId: result.entryId,
        after: {
          entryNumber: result.audit.entryNumber,
          fundCode: result.audit.fundCode,
          type: result.audit.type,
          amount: result.audit.amount,
          adminFee: result.audit.adminFee,
          memberNetAmount: result.audit.memberNetAmount,
          description: result.audit.description,
          cashBefore: result.audit.cashBefore,
          cashAfter: result.audit.cashAfter,
          memberId: result.audit.memberId,
          memberCode: result.audit.memberCode,
          memberBalanceBefore: result.audit.memberBalanceBefore,
          memberBalanceAfter: result.audit.memberBalanceAfter,
          receiptId: result.audit.receiptId,
          receiptNumber: result.audit.receiptNumber,
        },
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })
    }

    const movement = await this.getLedgerEntry(associationId, result.entryId)

    return {
      movement,
      created: result.created,
      receiptId:
        'audit' in result && result.audit
          ? result.audit.receiptId
          : movement.sourceId,
    }
  }

  private async associationMemberSavings(associationId: string): Promise<string> {
    const rows = await AppDataSource.query<Array<{ balance: string }>>(
      `SELECT COALESCE(SUM(entry.signed_amount), 0)::text AS balance
         FROM savings.savings_entries entry
         INNER JOIN savings.member_savings_accounts account
           ON account.id = entry.savings_account_id
         INNER JOIN core.members member ON member.id = account.member_id
        WHERE member.association_id = $1`,
      [associationId],
    )

    return rows[0]?.balance ?? '0'
  }

  private async linesForEntries(entryIds: string[]): Promise<Map<string, LineRow[]>> {
    const map = new Map<string, LineRow[]>()

    if (entryIds.length === 0) return map

    const rows = await AppDataSource.query<LineRow[]>(
      `SELECT line.id,
              line.journal_entry_id,
              line.account_id,
              account.code AS account_code,
              account.name AS account_name,
              account.account_class,
              account.normal_side,
              line.member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              line.debit::text AS debit,
              line.credit::text AS credit,
              line.line_note
         FROM finance.journal_lines line
         INNER JOIN finance.ledger_accounts account ON account.id = line.account_id
         LEFT JOIN core.members member ON member.id = line.member_id
         LEFT JOIN core.persons person ON person.id = member.person_id
        WHERE line.journal_entry_id = ANY($1::uuid[])
        ORDER BY line.debit DESC, line.credit DESC, line.id`,
      [entryIds],
    )

    for (const row of rows) {
      const current = map.get(row.journal_entry_id) ?? []
      current.push(row)
      map.set(row.journal_entry_id, current)
    }

    return map
  }

  private movementDto(
    entry: EntryRow,
    lines: LineRow[],
    cashLedgerAccountId: string | null,
  ): FundMovementDto {
    const cashEffectCents = cashLedgerAccountId
      ? lines
          .filter((line) => line.account_id === cashLedgerAccountId)
          .reduce((sum, line) => sum + moneyToCents(line.debit) - moneyToCents(line.credit), 0)
      : 0

    return {
      id: entry.id,
      entryNumber: entry.entry_number,
      bookedOn: dateOnly(entry.booked_on),
      description: entry.description,
      sourceType: entry.source_type,
      sourceId: entry.source_id,
      status: entry.status,
      createdAt: isoDateTime(entry.created_at) ?? '',
      postedAt: isoDateTime(entry.posted_at),
      createdBy: entry.created_by,
      cashEffect: centsToMoney(cashEffectCents),
      lines: lines.map(lineDto),
    }
  }

  private async activePlan(
    manager: EntityManager,
    associationId: string,
    onDate: string,
  ): Promise<ContributionPlan | null> {
    return manager
      .createQueryBuilder(ContributionPlan, 'plan')
      .where('plan.association_id = :associationId', { associationId })
      .andWhere("plan.status = 'active'")
      .andWhere('plan.effective_from <= :onDate', { onDate })
      .andWhere('(plan.effective_to IS NULL OR plan.effective_to >= :onDate)', { onDate })
      .orderBy('plan.effective_from', 'DESC')
      .getOne()
  }

  private async getOrCreateSavingsAccount(
    manager: EntityManager,
    memberId: string,
    plan: ContributionPlan,
  ): Promise<MemberSavingsAccount> {
    const rows = await manager.query<Array<{ id: string }>>(
      `SELECT id
         FROM savings.member_savings_accounts
        WHERE member_id = $1
          AND account_type = 'ordinary_savings'
          AND status = 'active'
        ORDER BY opened_on DESC
        LIMIT 1
        FOR UPDATE`,
      [memberId],
    )

    if (rows[0]) {
      const existing = await manager.findOne(MemberSavingsAccount, {
        where: { id: rows[0].id },
      })

      if (existing) return existing
    }

    return manager.save(
      manager.create(MemberSavingsAccount, {
        memberId,
        planId: plan.id,
        accountType: 'ordinary_savings',
        openedOn: todayIso(),
        closedOn: null,
        status: 'active',
      }),
    )
  }

  private async syncContributionDueFromDeposit(
    manager: import('typeorm').EntityManager,
    associationId: string,
    memberId: string,
    bookedOn: string,
    amountCents: number,
  ): Promise<void> {
    const period = bookedOn.slice(0, 7)
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period) || amountCents <= 0) return

    let due = await manager.findOne(ContributionDue, {
      where: { memberId, periodKey: period },
      lock: { mode: 'pessimistic_write' },
    })

    if (due && (due.status === SavingsDueStatus.WAIVED || due.status === SavingsDueStatus.CANCELLED)) {
      return
    }

    if (!due) {
      const plan = await this.activePlan(manager, associationId, bookedOn)
      if (!plan) return

      const accountRows = await manager.query<Array<{ id: string }>>(
        `SELECT id
           FROM savings.member_savings_accounts
          WHERE member_id = $1
            AND account_type = 'contribution_certificate'
            AND status = 'active'
          ORDER BY opened_on DESC
          LIMIT 1`,
        [memberId],
      )
      const account = accountRows[0]
      if (!account) return

      const configuration = await configurationService.getOrCreate(manager, associationId)
      const expectedAmount = money(
        configuration.montoAportacionMensual ?? plan.amount,
      )
      const [yearPart = 0, monthPart = 1] = period.split('-').map(Number)
      const lastDay = new Date(Date.UTC(yearPart, monthPart, 0)).getUTCDate()
      const dueDay = Math.min(Math.max(Number(plan.dueDay), 1), lastDay)

      due = await manager.save(
        manager.create(ContributionDue, {
          memberId,
          savingsAccountId: account.id,
          planId: plan.id,
          periodKey: period,
          dueOn: `${period}-${String(dueDay).padStart(2, '0')}`,
          expectedAmount,
          paidAmount: '0.00',
          status: SavingsDueStatus.PENDING,
        }),
      )
    }

    const expectedCents = moneyToCents(due.expectedAmount)
    const paidCents = moneyToCents(due.paidAmount)

    if (expectedCents <= 0 || paidCents >= expectedCents) return

    const nextPaidCents = Math.min(expectedCents, paidCents + amountCents)
    due.paidAmount = centsToMoney(nextPaidCents)
    due.status =
      nextPaidCents >= expectedCents ? SavingsDueStatus.PAID : SavingsDueStatus.PARTIAL
    await manager.save(due)
  }

  private sourceType(
    type: TreasuryMovementType,
    isMemberMovement: boolean,
  ): string {
    if (isMemberMovement) {
      return type === 'deposit' ? 'savings_deposit' : 'savings_withdrawal'
    }

    return type === 'deposit'
      ? 'treasury_deposit'
      : type === 'income'
        ? 'treasury_income'
        : type === 'expense'
          ? 'treasury_expense'
          : 'treasury_withdrawal'
  }
}

export const treasuryService = new TreasuryService()
