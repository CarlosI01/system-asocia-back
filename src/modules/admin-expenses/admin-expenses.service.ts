import type { EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import { AdminExpenseMovement } from '../../entities'
import { AppError } from '../../utils/AppError'
import { auditService } from '../audit/audit.service'
import type { AuditContext } from '../audit/audit.context'
import {
  assertPeriodOpen,
  cashBalance,
  createJournalEntry,
  getFundAccounts,
  getFundForUpdate,
  lockAssociation,
  nextEntryNumber,
} from '../finance/ledger.service'
import { centsToMoney, moneyToCents } from '../finance/finance.constants'
import type { CreateAdminExpenseInput } from './admin-expenses.schema'

export type AdminExpenseSummary = {
  totalCollected: string
  totalSpent: string
  availableBalance: string
  movementsCount: number
}

export type AdminExpenseMovementDto = {
  id: string
  expenseDate: string
  concept: string
  amount: string
  responsible: string
  note: string | null
  journalEntryId: string | null
  journalEntryNumber: string | null
  createdAt: string
}

type MovementRow = {
  id: string
  expense_date: string | Date
  concept: string
  amount: string
  responsible: string
  note: string | null
  journal_entry_id: string | null
  entry_number: string | null
  created_at: string | Date
}

function dateOnly(value: string | Date): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function isoDateTime(value: string | Date): string {
  const parsed = value instanceof Date ? value : new Date(value)
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString()
}

function toMoney(value: unknown): string {
  const cents = Math.max(moneyToCents(value as string | number | null | undefined), 0)
  return centsToMoney(cents)
}

class AdminExpenseService {
  private async totals(
    manager: EntityManager,
    associationId: string,
  ): Promise<AdminExpenseSummary> {
    const [collectedRows, spentRows] = await Promise.all([
      manager.query<Array<{ total: string }>>(
        `SELECT COALESCE(SUM(receipt.admin_fee_amount), 0)::text AS total
           FROM finance.payment_receipts receipt
          WHERE receipt.association_id = $1
            AND receipt.status = 'confirmed'
            AND receipt.payment_kind IN (
              'savings_contribution',
              'savings_deposit',
              'voluntary_withdrawal'
            )`,
        [associationId],
      ),
      manager.query<Array<{ total: string; count: string }>>(
        `SELECT COALESCE(SUM(movement.amount), 0)::text AS total,
                COUNT(*)::text AS count
           FROM finance.admin_expense_movements movement
          WHERE movement.association_id = $1`,
        [associationId],
      ),
    ])

    const collectedCents = Math.max(
      moneyToCents(collectedRows[0]?.total ?? '0.00'),
      0,
    )
    const spentCents = Math.max(moneyToCents(spentRows[0]?.total ?? '0.00'), 0)
    const availableCents = Math.max(collectedCents - spentCents, 0)

    return {
      totalCollected: centsToMoney(collectedCents),
      totalSpent: centsToMoney(spentCents),
      availableBalance: centsToMoney(availableCents),
      movementsCount: Number(spentRows[0]?.count ?? 0),
    }
  }

  async summary(associationId: string): Promise<AdminExpenseSummary> {
    return this.totals(AppDataSource.manager, associationId)
  }

  async list(
    associationId: string,
  ): Promise<{ summary: AdminExpenseSummary; data: AdminExpenseMovementDto[] }> {
    const [summary, rows] = await Promise.all([
      this.totals(AppDataSource.manager, associationId),
      AppDataSource.query<MovementRow[]>(
        `SELECT movement.id,
                movement.expense_date,
                movement.concept,
                movement.amount::text AS amount,
                movement.responsible,
                movement.note,
                movement.journal_entry_id,
                entry.entry_number,
                movement.created_at
           FROM finance.admin_expense_movements movement
           LEFT JOIN finance.journal_entries entry ON entry.id = movement.journal_entry_id
          WHERE movement.association_id = $1
          ORDER BY movement.expense_date DESC, movement.created_at DESC`,
        [associationId],
      ),
    ])

    return {
      summary,
      data: rows.map((row) => ({
        id: row.id,
        expenseDate: dateOnly(row.expense_date),
        concept: row.concept,
        amount: toMoney(row.amount),
        responsible: row.responsible,
        note: row.note,
        journalEntryId: row.journal_entry_id,
        journalEntryNumber: row.entry_number,
        createdAt: isoDateTime(row.created_at),
      })),
    }
  }

  async createExpense(
    associationId: string,
    input: CreateAdminExpenseInput,
    context: AuditContext,
  ): Promise<{ movement: AdminExpenseMovementDto; summary: AdminExpenseSummary }> {
    if (!context.actorUserId) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }

    const amountCents = moneyToCents(input.amount)
    const cleanConcept = input.concept.trim()
    const cleanResponsible = input.responsible.trim()
    const cleanNote = input.note?.trim() || null

    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const fund = await getFundForUpdate(manager, associationId, 'savings')
      const accounts = await getFundAccounts(manager, fund)
      await assertPeriodOpen(manager, fund.id, input.expenseDate)

      const before = await this.totals(manager, associationId)
      if (amountCents > moneyToCents(before.availableBalance)) {
        throw new AppError(
          422,
          'INSUFFICIENT_ADMIN_EXPENSE_FUND',
          'El egreso supera el saldo disponible del Fondo de Gastos Administrativos.',
          [
            {
              field: 'amount',
              message: `Disponible: ${before.availableBalance}; egreso solicitado: ${centsToMoney(amountCents)}.`,
            },
          ],
        )
      }

      const cashCents = moneyToCents(await cashBalance(manager, accounts.cash.id))
      if (amountCents > cashCents) {
        throw new AppError(
          422,
          'INSUFFICIENT_FUNDS',
          'La caja del fondo de ahorro no tiene liquidez suficiente para este egreso.',
          [
            {
              field: 'amount',
              message: `Caja disponible: ${centsToMoney(cashCents)}; egreso: ${centsToMoney(amountCents)}.`,
            },
          ],
        )
      }

      const movement = await manager.save(
        manager.create(AdminExpenseMovement, {
          associationId,
          fundId: fund.id,
          journalEntryId: null,
          expenseDate: input.expenseDate,
          concept: cleanConcept,
          amount: centsToMoney(amountCents),
          responsible: cleanResponsible,
          note: cleanNote,
          createdBy: context.actorUserId,
        }),
      )

      const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
      const description = `Egreso gasto administrativo: ${cleanConcept}`
      const { entry } = await createJournalEntry(manager, {
        fundId: fund.id,
        entryNumber,
        bookedOn: input.expenseDate,
        description: `${description} · ${cleanResponsible}`,
        sourceType: 'admin_expense_egreso',
        sourceId: movement.id,
        createdBy: context.actorUserId ?? accounts.cash.id,
        postedBy: context.actorUserId ?? accounts.cash.id,
        lines: [
          {
            accountId: accounts.income.id,
            memberId: null,
            debitCents: amountCents,
            creditCents: 0,
            note: `${cleanConcept} · Responsable: ${cleanResponsible}`,
          },
          {
            accountId: accounts.cash.id,
            memberId: null,
            debitCents: 0,
            creditCents: amountCents,
            note: cleanNote ?? description,
          },
        ],
      })

      movement.journalEntryId = entry.id
      await manager.save(movement)

      const after = await this.totals(manager, associationId)

      return {
        movement: {
          id: movement.id,
          expenseDate: dateOnly(movement.expenseDate),
          concept: movement.concept,
          amount: toMoney(movement.amount),
          responsible: movement.responsible,
          note: movement.note,
          journalEntryId: entry.id,
          journalEntryNumber: entry.entryNumber,
          createdAt: isoDateTime(movement.createdAt),
        },
        summary: after,
        entryId: entry.id,
        entryNumber,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'finance.admin_expense_recorded',
      entitySchema: 'finance',
      entityTable: 'admin_expense_movements',
      entityId: result.movement.id,
      after: {
        expenseDate: result.movement.expenseDate,
        concept: result.movement.concept,
        amount: result.movement.amount,
        responsible: result.movement.responsible,
        note: result.movement.note,
        journalEntryId: result.entryId,
        journalEntryNumber: result.entryNumber,
        availableBalance: result.summary.availableBalance,
      },
      reason: result.movement.concept,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return { movement: result.movement, summary: result.summary }
  }
}

export const adminExpenseService = new AdminExpenseService()
