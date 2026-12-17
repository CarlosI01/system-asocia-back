import type { EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  PaymentReceipt,
  ProfitDistributionAllocation,
  ProfitDistributionBatch,
  SavingsEntry,
} from '../../entities'
import { FinancePaymentStatus } from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { auditService } from '../audit/audit.service'
import type { AuditContext } from '../audit/audit.context'
import {
  accountBalances,
  beginIdempotency,
  completeIdempotency,
  createJournalEntry,
  getFundAccounts,
  getFundForUpdate,
  lockAssociation,
  nextEntryNumber,
  nextReceiptNumber,
} from '../finance/ledger.service'
import {
  centsToMoney,
  INTERNAL_CREDIT_METHOD,
  moneyToCents,
  periodBounds,
  todayIso,
} from '../finance/finance.constants'
import { notificationsService } from '../notifications/notifications.dispatch'
import type {
  ProfitDistributionInput,
  ProfitDistributionListQuery,
} from './profit-distribution.schema'

type WeightRow = {
  member_id: string
  member_code: string
  given_names: string
  family_names: string
  account_id: string
  weighted_balance: string
  average_balance: string
}

type CalculatedAllocation = {
  memberId: string
  memberCode: string
  memberName: string
  accountId: string
  weightedBalance: string
  averageBalance: string
  weightRatio: string
  allocatedAmount: string
  allocatedCents: number
  remainder: bigint
}

type DistributionDetail = {
  id: string
  batchNumber: string
  period: string
  periodStart: string
  periodEnd: string
  daysInPeriod: number
  totalAmount: string
  distributedAmount: string
  totalWeight: string
  status: string
  notes: string | null
  createdAt: string
  postedAt: string | null
  createdBy: string | null
  journalEntry: {
    id: string
    entryNumber: string
    bookedOn: string
    description: string
    status: string
  } | null
  allocations: Array<{
    id: string
    memberId: string
    memberCode: string
    memberName: string
    weightedBalance: string
    averageBalance: string
    weightRatio: string
    allocatedAmount: string
    receipt: {
      id: string
      receiptNumber: string
      medioPago: string
      capital: string
      interest: string
      penalty: string
      receivedOn: string
      status: string
    } | null
  }>
}

function daysInRange(start: string, end: string): number {
  const startDate = new Date(`${start}T00:00:00Z`)
  const endDate = new Date(`${end}T00:00:00Z`)
  return Math.round((endDate.getTime() - startDate.getTime()) / 86_400_000) + 1
}

function decimalToScaled(value: string, scale: number): bigint {
  const normalized = String(value).trim()
  const [wholePart, fractionPart = ''] = normalized.split('.')
  const whole = BigInt(wholePart || '0')
  const fraction = BigInt((fractionPart + '0'.repeat(scale)).slice(0, scale) || '0')
  return whole * 10n ** BigInt(scale) + fraction
}

function ratio(weightScaled: bigint, totalScaled: bigint): string {
  if (totalScaled <= 0n) return '0.00000000'
  return (Number(weightScaled) / Number(totalScaled)).toFixed(8)
}

class ProfitDistributionService {
  private async nextBatchNumber(
    manager: EntityManager,
    associationId: string,
  ): Promise<string> {
    const rows = await manager.query<Array<{ sequence: number }>>(
      `SELECT COALESCE(MAX((substring(batch_number from '([0-9]+)$'))::int), 0) AS sequence
         FROM finance.profit_distribution_batches
        WHERE association_id = $1`,
      [associationId],
    )

    const next = Number(rows[0]?.sequence ?? 0) + 1
    return `RD-${new Date().getUTCFullYear()}-${String(next).padStart(6, '0')}`
  }

  private async calculateAllocations(
    manager: EntityManager,
    associationId: string,
    period: string,
    totalCents: number,
  ): Promise<{
    rows: WeightRow[]
    allocations: CalculatedAllocation[]
    totalWeightScaled: bigint
  }> {
    const bounds = periodBounds(period)
    const rows = await manager.query<WeightRow[]>(
      `WITH days AS (
         SELECT generate_series($1::date, $2::date, interval '1 day')::date AS day
       ),
       accounts AS (
         SELECT account.id, account.member_id
           FROM savings.member_savings_accounts account
           INNER JOIN core.members member ON member.id = account.member_id
          WHERE member.association_id = $3
            AND account.account_type = 'voluntary_credit_fund'
            AND account.status = 'active'
            AND account.closed_on IS NULL
       ),
       daily AS (
         SELECT account.member_id,
                days.day,
                COALESCE(
                  SUM(entry.signed_amount) FILTER (WHERE entry.value_date <= days.day),
                  0
                ) AS balance
           FROM accounts account
           CROSS JOIN days
           LEFT JOIN savings.savings_entries entry
             ON entry.savings_account_id = account.id
          GROUP BY account.member_id, days.day
       ),
       weights AS (
         SELECT member_id,
                SUM(balance) AS weighted_balance,
                AVG(balance) AS average_balance
           FROM daily
          GROUP BY member_id
         HAVING SUM(balance) > 0
       )
       SELECT weights.member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              account.id AS account_id,
              weights.weighted_balance::text AS weighted_balance,
              ROUND(weights.average_balance, 2)::text AS average_balance
         FROM weights
         INNER JOIN core.members member ON member.id = weights.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN LATERAL (
           SELECT id
             FROM savings.member_savings_accounts
            WHERE member_id = weights.member_id
              AND account_type = 'voluntary_credit_fund'
              AND status = 'active'
            ORDER BY opened_on DESC
            LIMIT 1
         ) account ON true
        ORDER BY weights.weighted_balance DESC, member.member_code`,
      [bounds.start, bounds.end, associationId],
    )

    const totalWeightScaled = rows.reduce(
      (sum, row) => sum + decimalToScaled(row.weighted_balance, 4),
      0n,
    )

    if (totalWeightScaled <= 0n || rows.length === 0) {
      throw new AppError(
        422,
        'NO_VOLUNTARY_FUND_BALANCES',
        'No existen saldos en el fondo voluntario para distribuir rendimientos en el período.',
      )
    }

    const totalCentsBig = BigInt(totalCents)
    let assignedCents = 0n

    const drafts = rows.map((row) => {
      const weightScaled = decimalToScaled(row.weighted_balance, 4)
      const numerator = totalCentsBig * weightScaled
      const base = numerator / totalWeightScaled
      const remainder = numerator % totalWeightScaled

      assignedCents += base

      return {
        row,
        weightScaled,
        base,
        remainder,
      }
    })

    let pendingCents = totalCentsBig - assignedCents
    const ordered = [...drafts].sort((a, b) => {
      if (a.remainder === b.remainder) {
        return Number(b.weightScaled - a.weightScaled)
      }
      return a.remainder > b.remainder ? -1 : 1
    })

    for (const draft of ordered) {
      if (pendingCents <= 0n) break
      draft.base += 1n
      pendingCents -= 1n
    }

    const allocations: CalculatedAllocation[] = drafts
      .map((draft) => ({
        memberId: draft.row.member_id,
        memberCode: draft.row.member_code,
        memberName: `${draft.row.given_names} ${draft.row.family_names}`.trim(),
        accountId: draft.row.account_id,
        weightedBalance: draft.row.weighted_balance,
        averageBalance: draft.row.average_balance,
        weightRatio: ratio(draft.weightScaled, totalWeightScaled),
        allocatedAmount: centsToMoney(Number(draft.base)),
        allocatedCents: Number(draft.base),
        remainder: draft.remainder,
      }))
      .filter((allocation) => allocation.allocatedCents > 0)

    const distributed = allocations.reduce(
      (sum, allocation) => sum + allocation.allocatedCents,
      0,
    )

    if (distributed !== totalCents) {
      throw new AppError(
        500,
        'PROFIT_DISTRIBUTION_MISMATCH',
        'La distribución calculada no coincide con el monto total.',
      )
    }

    return { rows, allocations, totalWeightScaled }
  }

  async preview(
    associationId: string,
    input: ProfitDistributionInput,
  ): Promise<{
    period: string
    periodStart: string
    periodEnd: string
    daysInPeriod: number
    totalAmount: string
    totalWeight: string
    allocations: Array<{
      memberId: string
      memberCode: string
      memberName: string
      averageBalance: string
      weightedBalance: string
      weightRatio: string
      allocatedAmount: string
    }>
  }> {
    const bounds = periodBounds(input.period)

    if (bounds.end > todayIso()) {
      throw new AppError(
        422,
        'PROFIT_PERIOD_NOT_CLOSED',
        'Solo se pueden distribuir rendimientos de períodos cerrados.',
      )
    }

    const totalCents = moneyToCents(input.totalAmount)
    const { allocations, totalWeightScaled } = await this.calculateAllocations(
      AppDataSource.manager,
      associationId,
      input.period,
      totalCents,
    )

    return {
      period: input.period,
      periodStart: bounds.start,
      periodEnd: bounds.end,
      daysInPeriod: daysInRange(bounds.start, bounds.end),
      totalAmount: centsToMoney(totalCents),
      totalWeight: (Number(totalWeightScaled) / 10_000).toFixed(4),
      allocations: allocations.map((allocation) => ({
        memberId: allocation.memberId,
        memberCode: allocation.memberCode,
        memberName: allocation.memberName,
        averageBalance: allocation.averageBalance,
        weightedBalance: allocation.weightedBalance,
        weightRatio: allocation.weightRatio,
        allocatedAmount: allocation.allocatedAmount,
      })),
    }
  }

  async post(
    associationId: string,
    input: ProfitDistributionInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ): Promise<{ created: boolean; batchId: string }> {
    const actorUserId = context.actorUserId

    if (!actorUserId) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }

    const bounds = periodBounds(input.period)

    if (bounds.end > todayIso()) {
      throw new AppError(
        422,
        'PROFIT_PERIOD_NOT_CLOSED',
        'Solo se pueden distribuir rendimientos de períodos cerrados.',
      )
    }

    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const reservation = await beginIdempotency(manager, {
        associationId,
        actorUserId,
        operation: 'credit.profit_distribution.create',
        key: idempotencyKey ?? input.idempotencyKey,
        request: {
          period: input.period,
          totalAmount: input.totalAmount,
          notes: input.notes ?? null,
        },
      })

      if (reservation.existingResourceId) {
        return {
          created: false,
          batchId: reservation.existingResourceId,
          audit: null,
        }
      }

      const existing = await manager.query<Array<{ id: string }>>(
        `SELECT id
           FROM finance.profit_distribution_batches
          WHERE association_id = $1 AND period_key = $2
          LIMIT 1`,
        [associationId, input.period],
      )

      if (existing[0]) {
        throw new AppError(
          409,
          'PROFIT_DISTRIBUTION_ALREADY_EXISTS',
          `El período ${input.period} ya tiene una distribución registrada.`,
        )
      }

      const fund = await getFundForUpdate(manager, associationId, 'loan')
      const accounts = await getFundAccounts(manager, fund)

      if (!accounts.voluntaryCredit || !accounts.profitDistribution) {
        throw new AppError(
          500,
          'FUND_NOT_CONFIGURED',
          'El fondo de crédito no tiene las cuentas de fondo voluntario o distribución.',
        )
      }

      const totalCents = moneyToCents(input.totalAmount)
      const balances = await accountBalances(manager, fund.id)
      const income = balances.find((account) => account.id === accounts.income.id)
      const distributed = balances.find(
        (account) => account.id === accounts.profitDistribution!.id,
      )
      const distributableCents =
        moneyToCents(income?.balance ?? '0') -
        moneyToCents(distributed?.balance ?? '0')

      if (totalCents > distributableCents) {
        throw new AppError(
          422,
          'INSUFFICIENT_DISTRIBUTABLE_INCOME',
          `El monto a distribuir supera los ingresos netos disponibles (${centsToMoney(Math.max(distributableCents, 0))}).`,
        )
      }

      const { allocations, totalWeightScaled } = await this.calculateAllocations(
        manager,
        associationId,
        input.period,
        totalCents,
      )
      const batchNumber = await this.nextBatchNumber(manager, associationId)
      const batch = await manager.save(
        manager.create(ProfitDistributionBatch, {
          associationId,
          batchNumber,
          periodKey: input.period,
          periodStart: bounds.start,
          periodEnd: bounds.end,
          daysInPeriod: daysInRange(bounds.start, bounds.end),
          totalAmount: centsToMoney(totalCents),
          distributedAmount: centsToMoney(totalCents),
          totalWeight: (Number(totalWeightScaled) / 10_000).toFixed(4),
          status: 'posted',
          notes: input.notes ?? null,
          journalEntryId: null,
          createdBy: actorUserId,
          postedBy: actorUserId,
          idempotencyKeyHmac: null,
          postedAt: new Date(),
        }),
      )

      const postingDate = todayIso()
      let created = 0
      let lastEntryNumber: string | null = null

      // Un asiento y un comprobante por socio: la tabla de comprobantes exige
      // un journal_entry_id único por recibo.
      for (const allocation of allocations) {
        const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
        const { entry, lines } = await createJournalEntry(manager, {
          fundId: fund.id,
          entryNumber,
          bookedOn: postingDate,
          description: `Rendimiento ${input.period} · ${batchNumber} · ${allocation.memberCode}`,
          sourceType: 'profit_distribution',
          sourceId: batch.id,
          createdBy: actorUserId,
          postedBy: actorUserId,
          lines: [
            {
              accountId: accounts.profitDistribution!.id,
              memberId: allocation.memberId,
              debitCents: allocation.allocatedCents,
              creditCents: 0,
              note: `Distribución ${input.period}`,
            },
            {
              accountId: accounts.voluntaryCredit!.id,
              memberId: allocation.memberId,
              debitCents: 0,
              creditCents: allocation.allocatedCents,
              note: `Rendimiento ${input.period}`,
            },
          ],
        })
        const creditLine = lines.find((line) => moneyToCents(line.credit) > 0)

        const receiptNumber = await nextReceiptNumber(manager, associationId)
        const receipt = await manager.save(
          manager.create(PaymentReceipt, {
            associationId,
            fundId: fund.id,
            memberId: allocation.memberId,
            receiptNumber,
            paymentKind: 'profit_distribution',
            grossAmount: allocation.allocatedAmount,
            paymentMethod: INTERNAL_CREDIT_METHOD,
            medioPago: 'TRANSFERENCIA',
            capitalAmount: '0.00',
            interestAmount: allocation.allocatedAmount,
            penaltyAmount: '0.00',
            externalReference: batchNumber,
            receivedOn: postingDate,
            status: FinancePaymentStatus.CONFIRMED,
            receivedBy: actorUserId,
            confirmedBy: actorUserId,
            confirmedAt: new Date(),
            reversalOfId: null,
            journalEntryId: entry.id,
            idempotencyKeyHmac: null,
          }),
        )

        const savingsEntry = await manager.save(
          manager.create(SavingsEntry, {
            savingsAccountId: allocation.accountId,
            paymentAllocationId: null,
            journalLineId: creditLine?.id ?? null,
            movementType: 'profit_distribution',
            signedAmount: allocation.allocatedAmount,
            valueDate: postingDate,
            recognizedAt: new Date(),
            note: `Rendimiento del fondo voluntario ${input.period}`,
          }),
        )

        await manager.save(
          manager.create(ProfitDistributionAllocation, {
            batchId: batch.id,
            memberId: allocation.memberId,
            savingsAccountId: allocation.accountId,
            weightedBalance: allocation.weightedBalance,
            averageBalance: allocation.averageBalance,
            weightRatio: allocation.weightRatio,
            allocatedAmount: allocation.allocatedAmount,
            receiptId: receipt.id,
            journalLineId: creditLine?.id ?? null,
            savingsEntryId: savingsEntry.id,
          }),
        )

        created += 1
        lastEntryNumber = entryNumber
      }

      await completeIdempotency(manager, reservation.record, batch.id, 201)

      return {
        created: true,
        batchId: batch.id,
        audit: {
          batchNumber,
          period: input.period,
          totalAmount: centsToMoney(totalCents),
          totalWeight: batch.totalWeight,
          allocations: created,
          entryNumber: lastEntryNumber,
          journalEntryId: null,
        },
      }
    })

    if (result.audit) {
      await auditService.record({
        associationId,
        actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'credit.profit_distributed',
        entitySchema: 'finance',
        entityTable: 'profit_distribution_batches',
        entityId: result.batchId,
        after: result.audit,
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })

      const detail = await this.get(associationId, result.batchId)
      await notificationsService.createForMembers(
        detail.allocations.map((allocation) => allocation.memberId),
        {
          kind: 'credit',
          title: 'Rendimiento del fondo voluntario acreditado',
          message: `Se acreditó el rendimiento del período ${input.period}. Consulta el detalle de tu fondo voluntario para crédito.`,
          relatedEntityType: 'profit_distribution_batch',
          relatedEntityId: result.batchId,
        },
      )
    }

    return { created: result.created, batchId: result.batchId }
  }

  async list(
    associationId: string,
    query: ProfitDistributionListQuery,
  ): Promise<{
    data: Array<Record<string, unknown>>
    meta: { page: number; limit: number; total: number; totalPages: number }
  }> {
    const params: unknown[] = [associationId]
    const filters = ['batch.association_id = $1']

    if (query.period) {
      params.push(query.period)
      filters.push(`batch.period_key = $${params.length}`)
    }

    const where = filters.join(' AND ')
    const countRows = await AppDataSource.query<Array<{ total: string }>>(
      `SELECT COUNT(*)::text AS total
         FROM finance.profit_distribution_batches batch
        WHERE ${where}`,
      params,
    )
    const total = Number(countRows[0]?.total ?? 0)

    params.push(query.limit, (query.page - 1) * query.limit)
    const rows = await AppDataSource.query<
      Array<{
        id: string
        batch_number: string
        period_key: string
        total_amount: string
        distributed_amount: string
        total_weight: string
        status: string
        posted_at: Date | string | null
        allocations: string
        created_by_name: string | null
      }>
    >(
      `SELECT batch.id,
              batch.batch_number,
              batch.period_key,
              batch.total_amount::text AS total_amount,
              batch.distributed_amount::text AS distributed_amount,
              batch.total_weight::text AS total_weight,
              batch.status,
              batch.posted_at,
              COUNT(allocation.id)::text AS allocations,
              trim(concat(person.given_names, ' ', person.family_names)) AS created_by_name
         FROM finance.profit_distribution_batches batch
         LEFT JOIN finance.profit_distribution_allocations allocation
           ON allocation.batch_id = batch.id
         LEFT JOIN auth.users actor ON actor.id = batch.created_by
         LEFT JOIN core.persons person ON person.id = actor.person_id
        WHERE ${where}
        GROUP BY batch.id, person.given_names, person.family_names
        ORDER BY batch.posted_at DESC NULLS LAST, batch.created_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    )

    return {
      data: rows.map((row) => ({
        id: row.id,
        batchNumber: row.batch_number,
        period: row.period_key,
        totalAmount: centsToMoney(moneyToCents(row.total_amount)),
        distributedAmount: centsToMoney(moneyToCents(row.distributed_amount)),
        totalWeight: row.total_weight,
        status: row.status,
        postedAt: row.posted_at ? new Date(row.posted_at).toISOString() : null,
        allocations: Number(row.allocations),
        createdBy: row.created_by_name || null,
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    }
  }

  async get(associationId: string, batchId: string): Promise<DistributionDetail> {
    const rows = await AppDataSource.query<
      Array<{
        id: string
        batch_number: string
        period_key: string
        period_start: string
        period_end: string
        days_in_period: number
        total_amount: string
        distributed_amount: string
        total_weight: string
        status: string
        notes: string | null
        created_at: Date | string
        posted_at: Date | string | null
        created_by: string | null
        journal_entry_id: string | null
        entry_number: string | null
        booked_on: string | null
        entry_description: string | null
        entry_status: string | null
      }>
    >(
      `SELECT batch.id,
              batch.batch_number,
              batch.period_key,
              batch.period_start::text AS period_start,
              batch.period_end::text AS period_end,
              batch.days_in_period,
              batch.total_amount::text AS total_amount,
              batch.distributed_amount::text AS distributed_amount,
              batch.total_weight::text AS total_weight,
              batch.status,
              batch.notes,
              batch.created_at,
              batch.posted_at,
              batch.created_by,
              entry.id AS journal_entry_id,
              entry.entry_number,
              entry.booked_on::text AS booked_on,
              entry.description AS entry_description,
              entry.status AS entry_status
         FROM finance.profit_distribution_batches batch
         LEFT JOIN finance.journal_entries entry ON entry.id = batch.journal_entry_id
        WHERE batch.id = $1 AND batch.association_id = $2`,
      [batchId, associationId],
    )

    const batch = rows[0]

    if (!batch) {
      throw new AppError(404, 'PROFIT_DISTRIBUTION_NOT_FOUND', 'La distribución no existe.')
    }

    const allocations = await AppDataSource.query<
      Array<{
        id: string
        member_id: string
        member_code: string
        given_names: string
        family_names: string
        weighted_balance: string
        average_balance: string
        weight_ratio: string
        allocated_amount: string
        receipt_id: string | null
        receipt_number: string | null
        medio_pago: string | null
        capital_amount: string | null
        interest_amount: string | null
        penalty_amount: string | null
        received_on: string | null
        receipt_status: string | null
      }>
    >(
      `SELECT allocation.id,
              allocation.member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              allocation.weighted_balance::text AS weighted_balance,
              allocation.average_balance::text AS average_balance,
              allocation.weight_ratio::text AS weight_ratio,
              allocation.allocated_amount::text AS allocated_amount,
              receipt.id AS receipt_id,
              receipt.receipt_number,
              receipt.medio_pago,
              receipt.capital_amount::text AS capital_amount,
              receipt.interest_amount::text AS interest_amount,
              receipt.penalty_amount::text AS penalty_amount,
              receipt.received_on::text AS received_on,
              receipt.status AS receipt_status
         FROM finance.profit_distribution_allocations allocation
         INNER JOIN core.members member ON member.id = allocation.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         LEFT JOIN finance.payment_receipts receipt ON receipt.id = allocation.receipt_id
        WHERE allocation.batch_id = $1
        ORDER BY member.member_code`,
      [batchId],
    )

    return {
      id: batch.id,
      batchNumber: batch.batch_number,
      period: batch.period_key,
      periodStart: batch.period_start,
      periodEnd: batch.period_end,
      daysInPeriod: Number(batch.days_in_period),
      totalAmount: centsToMoney(moneyToCents(batch.total_amount)),
      distributedAmount: centsToMoney(moneyToCents(batch.distributed_amount)),
      totalWeight: batch.total_weight,
      status: batch.status,
      notes: batch.notes,
      createdAt: new Date(batch.created_at).toISOString(),
      postedAt: batch.posted_at ? new Date(batch.posted_at).toISOString() : null,
      createdBy: batch.created_by,
      journalEntry: batch.journal_entry_id
        ? {
            id: batch.journal_entry_id,
            entryNumber: batch.entry_number ?? '',
            bookedOn: batch.booked_on ?? '',
            description: batch.entry_description ?? '',
            status: batch.entry_status ?? '',
          }
        : null,
      allocations: allocations.map((allocation) => ({
        id: allocation.id,
        memberId: allocation.member_id,
        memberCode: allocation.member_code,
        memberName: `${allocation.given_names} ${allocation.family_names}`.trim(),
        weightedBalance: allocation.weighted_balance,
        averageBalance: allocation.average_balance,
        weightRatio: allocation.weight_ratio,
        allocatedAmount: allocation.allocated_amount,
        receipt: allocation.receipt_id
          ? {
              id: allocation.receipt_id,
              receiptNumber: allocation.receipt_number ?? '',
              medioPago: allocation.medio_pago ?? '',
              capital: centsToMoney(moneyToCents(allocation.capital_amount)),
              interest: centsToMoney(moneyToCents(allocation.interest_amount)),
              penalty: centsToMoney(moneyToCents(allocation.penalty_amount)),
              receivedOn: allocation.received_on ?? '',
              status: allocation.receipt_status ?? '',
            }
          : null,
      })),
    }
  }
}

export const profitDistributionService = new ProfitDistributionService()
