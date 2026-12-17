import type { EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  Member,
  MemberLiquidation,
  MemberStatusEvent,
  SavingsEntry,
} from '../../entities'
import {
  CoreMemberStatus,
  GovernanceFineStatus,
} from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import type { AuditContext } from '../audit/audit.context'
import { auditService } from '../audit/audit.service'
import { configurationService } from '../configuration/configuration.service'
import {
  assertPeriodOpen,
  cashBalance,
  createJournalEntry,
  getFundAccounts,
  getFundForUpdate,
  lockAssociation,
  memberFundBalances,
  nextEntryNumber,
} from '../finance/ledger.service'
import {
  centsToMoney as toMoney,
  moneyToCents as toCents,
  todayIso,
} from '../finance/finance.constants'
import { notificationsService } from '../notifications/notifications.dispatch'
import type {
  ExecuteLiquidationInput,
  ListLiquidationsQuery,
} from './liquidations.schema'

type MemberRow = {
  id: string
  association_id: string
  member_code: string
  joined_on: string
  status: CoreMemberStatus
  given_names: string
  family_names: string
  identity_type: string | null
  identity_last4: string | null
}

type OwnLoanRow = {
  id: string
  loan_number: string
  status: string
  principal_outstanding: string
  interest_outstanding: string
  total_outstanding: string
}

type GuarantorLoanRow = {
  id: string
  loan_number: string
  status: string
  borrower_code: string
  borrower_name: string
  principal_outstanding: string
  interest_outstanding: string
  total_outstanding: string
}

type FineRow = {
  id: string
  meeting_title: string
  amount: string
  paid_amount: string
  pending_amount: string
  status: string
  created_at: Date | string
}

type LiquidationListRow = {
  id: string
  settlement_number: string
  status: string
  member_id: string
  member_code: string
  given_names: string
  family_names: string
  effective_on: string
  total_haberes: string
  total_deductions: string
  net_payable: string
  reason: string
  created_at: Date | string
  liquidated_by: string | null
}

type LiquidationDetailRow = LiquidationListRow & {
  association_display_name: string
  association_legal_name: string
  currency: string
  previous_member_status: string
  notes: string | null
  certificates_total: string
  annual_savings_base: string
  ordinary_savings_total: string
  annual_savings_total: string
  rendimientos_total: string
  fines_pending_total: string
  fines_applied_total: string
  admin_expense: string
  admin_expense_applied: string
  payment_method: string
  external_reference: string | null
  fine_ids: unknown
  journal_entry_ids: unknown
  savings_journal_entry_id: string | null
  loan_journal_entry_id: string | null
  member_joined_on: string
  member_identity_type: string | null
  member_identity_last4: string | null
  member_ended_on: string | null
  savings_entry_number: string | null
  loan_entry_number: string | null
}

function dateOnly(value: Date | string | null | undefined): string | null {
  if (!value) return null
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  return String(value).slice(0, 10)
}

function isoDateTime(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const parsed = value instanceof Date ? value : new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

function fullName(row: { given_names: string; family_names: string }): string {
  return `${row.given_names} ${row.family_names}`.trim()
}

function jsonArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

class LiquidationService {
  private async loadMember(
    manager: EntityManager,
    associationId: string,
    memberId: string,
  ): Promise<MemberRow> {
    const rows = await manager.query<MemberRow[]>(
      `SELECT member.id,
              member.association_id,
              member.member_code,
              member.joined_on::text AS joined_on,
              member.status,
              person.given_names,
              person.family_names,
              person.identity_type,
              person.identity_last4
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE member.id = $1 AND member.association_id = $2`,
      [memberId, associationId],
    )
    if (!rows[0]) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }
    return rows[0]
  }

  private async calculatePreview(
    manager: EntityManager,
    associationId: string,
    memberId: string,
  ) {
    const member = await this.loadMember(manager, associationId, memberId)
    // La consulta de garantías requiere el person_id, que no viaja en MemberRow.
    const personRows = await manager.query<Array<{ person_id: string }>>(
      'SELECT person_id FROM core.members WHERE id = $1',
      [memberId],
    )
    const personId = personRows[0]?.person_id ?? null

    const ownLoans = await manager.query<OwnLoanRow[]>(
      `SELECT loan.id,
              loan.loan_number,
              loan.status::text AS status,
              loan.principal_outstanding::text AS principal_outstanding,
              loan.interest_outstanding::text AS interest_outstanding,
              (loan.principal_outstanding + loan.interest_outstanding)::text AS total_outstanding
         FROM credit.loans loan
        WHERE loan.member_id = $1
          AND loan.status IN ('pending_disbursement', 'active', 'overdue')
          AND (loan.principal_outstanding + loan.interest_outstanding) > 0
        ORDER BY loan.created_at ASC`,
      [memberId],
    )
    const guarantorLoans = personId
      ? await manager.query<GuarantorLoanRow[]>(
          `SELECT loan.id,
                  loan.loan_number,
                  loan.status::text AS status,
                  borrower.member_code AS borrower_code,
                  (borrower_person.given_names || ' ' || borrower_person.family_names) AS borrower_name,
                  loan.principal_outstanding::text AS principal_outstanding,
                  loan.interest_outstanding::text AS interest_outstanding,
                  (loan.principal_outstanding + loan.interest_outstanding)::text AS total_outstanding
             FROM credit.loans loan
             INNER JOIN credit.application_guarantors guarantor
               ON guarantor.application_id = loan.application_id
             INNER JOIN core.members borrower ON borrower.id = loan.member_id
             INNER JOIN core.persons borrower_person ON borrower_person.id = borrower.person_id
            WHERE guarantor.person_id = $2
              AND loan.member_id <> $1
              AND loan.status IN ('active', 'overdue')
              AND COALESCE(guarantor.status, '') NOT IN ('rejected', 'cancelled')
              AND (loan.principal_outstanding + loan.interest_outstanding) > 0
            ORDER BY loan.created_at ASC`,
          [memberId, personId],
        )
      : []

    const fineRows = await manager.query<FineRow[]>(
      `SELECT fine.id,
              meeting.title AS meeting_title,
              fine.amount::text AS amount,
              fine.paid_amount::text AS paid_amount,
              (fine.amount - fine.paid_amount)::text AS pending_amount,
              fine.status::text AS status,
              fine.created_at
         FROM governance.fines fine
         INNER JOIN governance.meetings meeting ON meeting.id = fine.meeting_id
        WHERE fine.member_id = $1
          AND meeting.association_id = $2
          AND fine.status NOT IN ('paid', 'waived', 'cancelled')
          AND fine.paid_amount < fine.amount
        ORDER BY fine.created_at ASC`,
      [memberId, associationId],
    )
    const [balances, profitRows, configuration] = await Promise.all([
      memberFundBalances(manager, memberId),
      manager.query<Array<{ profits: string }>>(
        `SELECT COALESCE(SUM(entry.signed_amount), 0)::text AS profits
           FROM savings.member_savings_accounts account
           INNER JOIN savings.savings_entries entry
             ON entry.savings_account_id = account.id
          WHERE account.member_id = $1
            AND account.account_type = 'voluntary_credit_fund'
            AND entry.movement_type = 'profit_distribution'`,
        [memberId],
      ),
      configurationService.getOrCreate(manager, associationId),
    ])

    const certificatesCents = Math.max(toCents(balances.certificates), 0)
    const ordinaryCents = Math.max(toCents(balances.ordinary), 0)
    const annualTotalCents = Math.max(toCents(balances.voluntary), 0)
    const profitsCents = Math.max(toCents(profitRows[0]?.profits ?? '0'), 0)
    const annualBaseCents = Math.max(annualTotalCents - profitsCents, 0)
    const annualSavingsTotalCents = annualBaseCents + ordinaryCents
    const finesCents = fineRows.reduce(
      (sum, fine) => sum + Math.max(toCents(fine.pending_amount), 0),
      0,
    )
    const adminExpenseCents = Math.max(
      toCents(configuration.montoGastoAdministrativo ?? '1.00'),
      0,
    )
    const totalHaberesCents =
      certificatesCents + annualSavingsTotalCents + profitsCents
    const totalDeductionsCents = finesCents + adminExpenseCents
    const netPayableCents = Math.max(totalHaberesCents - totalDeductionsCents, 0)

    const blockers: Array<{ code: string; message: string; field?: string }> = []
    if (member.status === CoreMemberStatus.INACTIVO_LIQUIDADO) {
      blockers.push({
        code: 'ALREADY_LIQUIDATED',
        message: 'El socio ya se encuentra en estado Inactivo liquidado.',
      })
    }
    if (member.status === CoreMemberStatus.DECEASED) {
      blockers.push({
        code: 'MEMBER_DECEASED',
        message: 'El socio registra estado Fallecido; la baja debe gestionarse por el proceso correspondiente.',
      })
    }
    if (ownLoans.length > 0) {
      const total = ownLoans.reduce((sum, loan) => sum + toCents(loan.total_outstanding), 0)
      blockers.push({
        code: 'OWN_LOANS_OUTSTANDING',
        message: `El socio mantiene ${ownLoans.length} crédito(s) vigente(s) con saldo pendiente de ${toMoney(total)}.`,
        field: 'loans',
      })
    }
    if (guarantorLoans.length > 0) {
      const total = guarantorLoans.reduce(
        (sum, loan) => sum + toCents(loan.total_outstanding),
        0,
      )
      blockers.push({
        code: 'GUARANTOR_EXPOSURE',
        message: `El socio figura como garante de ${guarantorLoans.length} crédito(s) activo(s) con exposición de ${toMoney(total)}.`,
        field: 'guarantor',
      })
    }

    return {
      member: {
        id: member.id,
        memberCode: member.member_code,
        name: fullName(member),
        status: member.status,
        joinedOn: dateOnly(member.joined_on),
      },
      blockers,
      canExecute: blockers.length === 0,
      breakdown: {
        certificates: toMoney(certificatesCents),
        annualSavingsBase: toMoney(annualBaseCents),
        ordinarySavings: toMoney(ordinaryCents),
        annualSavingsTotal: toMoney(annualSavingsTotalCents),
        rendimientos: toMoney(profitsCents),
        finesPending: toMoney(finesCents),
        adminExpense: toMoney(adminExpenseCents),
        totalHaberes: toMoney(totalHaberesCents),
        totalDeductions: toMoney(totalDeductionsCents),
        netPayable: toMoney(netPayableCents),
        shortfall: toMoney(Math.max(totalDeductionsCents - totalHaberesCents, 0)),
      },
      exposures: {
        ownLoans: ownLoans.map((loan) => ({
          id: loan.id,
          loanNumber: loan.loan_number,
          status: loan.status,
          totalOutstanding: toMoney(toCents(loan.total_outstanding)),
        })),
        guarantorLoans: guarantorLoans.map((loan) => ({
          id: loan.id,
          loanNumber: loan.loan_number,
          status: loan.status,
          borrowerCode: loan.borrower_code,
          borrowerName: loan.borrower_name,
          totalOutstanding: toMoney(toCents(loan.total_outstanding)),
        })),
      },
      pendingFines: fineRows.map((fine) => ({
        id: fine.id,
        meetingTitle: fine.meeting_title,
        amount: toMoney(toCents(fine.amount)),
        paidAmount: toMoney(toCents(fine.paid_amount)),
        pendingAmount: toMoney(toCents(fine.pending_amount)),
        status: fine.status,
        createdAt: isoDateTime(fine.created_at),
      })),
      raw: {
        member,
        certificatesCents,
        ordinaryCents,
        annualBaseCents,
        annualTotalCents,
        profitsCents,
        annualSavingsTotalCents,
        finesCents,
        adminExpenseCents,
        totalHaberesCents,
        totalDeductionsCents,
        netPayableCents,
        fines: fineRows,
      },
    }
  }

  async preview(associationId: string, memberId: string) {
    const preview = await this.calculatePreview(AppDataSource.manager, associationId, memberId)
    return {
      member: preview.member,
      blockers: preview.blockers,
      canExecute: preview.canExecute,
      breakdown: preview.breakdown,
      exposures: preview.exposures,
      pendingFines: preview.pendingFines,
      formula: {
        haberes: ['Certificados de Aportación', 'Ahorros Anuales', 'Rendimientos'],
        deducciones: ['Multas pendientes', 'Gasto administrativo'],
      },
    }
  }

  private async nextSettlementNumber(
    manager: EntityManager,
    associationId: string,
    effectiveOn: string,
  ): Promise<string> {
    const rows = await manager.query<Array<{ sequence: number }>>(
      `SELECT COALESCE(MAX((substring(settlement_number from '([0-9]+)$'))::int), 0)::int AS sequence
         FROM core.member_liquidations
        WHERE association_id = $1`,
      [associationId],
    )
    const next = Number(rows[0]?.sequence ?? 0) + 1
    return `LIQ-${effectiveOn.slice(0, 4)}-${String(next).padStart(6, '0')}`
  }

  async execute(
    associationId: string,
    memberId: string,
    input: ExecuteLiquidationInput,
    context: AuditContext,
  ) {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const memberLock = await manager.findOne(Member, {
        where: { id: memberId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!memberLock) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      const preview = await this.calculatePreview(manager, associationId, memberId)
      if (!preview.canExecute) {
        throw new AppError(
          409,
          'MEMBER_LIQUIDATION_BLOCKED',
          'No se puede dar de baja al socio mientras existan créditos vigentes o garantías activas.',
          preview.blockers.map((blocker) => ({
            field: blocker.field ?? 'member',
            message: blocker.message,
          })),
        )
      }

      const effectiveOn = input.effectiveOn ?? todayIso()
      const raw = preview.raw
      const adminExpenseAppliedCents = Math.min(raw.adminExpenseCents, raw.totalHaberesCents)
      const finesAppliedCents = Math.min(
        raw.finesCents,
        Math.max(raw.totalHaberesCents - adminExpenseAppliedCents, 0),
      )
      const appliedDeductionsCents = adminExpenseAppliedCents + finesAppliedCents
      const netPayableCents = raw.totalHaberesCents - appliedDeductionsCents

      const savingsComponentsCents = raw.certificatesCents + raw.ordinaryCents
      const loanComponentsCents = raw.annualTotalCents
      const deductionsFromSavingsCents = Math.min(savingsComponentsCents, appliedDeductionsCents)
      const deductionsFromLoanCents = appliedDeductionsCents - deductionsFromSavingsCents
      const cashFromSavingsCents = savingsComponentsCents - deductionsFromSavingsCents
      const cashFromLoanCents = loanComponentsCents - deductionsFromLoanCents

      const savingsFund = await getFundForUpdate(manager, associationId, 'savings')
      const loanFund = await getFundForUpdate(manager, associationId, 'loan')
      const savingsAccounts = await getFundAccounts(manager, savingsFund)
      const loanAccounts = await getFundAccounts(manager, loanFund)

      if (!savingsAccounts.memberCertificate || !savingsAccounts.memberSavings) {
        throw new AppError(
          500,
          'FUND_NOT_CONFIGURED',
          'El fondo de ahorro no tiene las cuentas de pasivo de Certificados y Ahorro.',
        )
      }
      if (!loanAccounts.voluntaryCredit) {
        throw new AppError(
          500,
          'FUND_NOT_CONFIGURED',
          'El fondo de crédito no tiene la cuenta de pasivo del Ahorro Anual.',
        )
      }

      if (savingsComponentsCents > 0) {
        await assertPeriodOpen(manager, savingsFund.id, effectiveOn)
      }
      if (loanComponentsCents > 0) {
        await assertPeriodOpen(manager, loanFund.id, effectiveOn)
      }

      const savingsCashCents = toCents(await cashBalance(manager, savingsAccounts.cash.id))
      const loanCashCents = toCents(await cashBalance(manager, loanAccounts.cash.id))

      if (cashFromSavingsCents > savingsCashCents) {
        throw new AppError(
          422,
          'INSUFFICIENT_FUNDS',
          'La caja del Fondo de Ahorro no tiene liquidez suficiente para pagar la liquidación.',
          [
            {
              field: 'amount',
              message: `Caja disponible: ${toMoney(savingsCashCents)}; requerido: ${toMoney(cashFromSavingsCents)}.`,
            },
          ],
        )
      }
      if (cashFromLoanCents > loanCashCents) {
        throw new AppError(
          422,
          'INSUFFICIENT_FUNDS',
          'La caja del fondo de crédito no tiene liquidez suficiente para pagar el Ahorro Anual y sus rendimientos.',
          [
            {
              field: 'amount',
              message: `Caja disponible: ${toMoney(loanCashCents)}; requerido: ${toMoney(cashFromLoanCents)}.`,
            },
          ],
        )
      }

      const actorId = context.actorUserId ?? memberLock.id
      const description = `Liquidación de haberes ${preview.member.memberCode} · ${preview.member.name}`
      let savingsEntryId: string | null = null
      let loanEntryId: string | null = null
      let savingsEntryNumber: string | null = null
      let loanEntryNumber: string | null = null
      let certificateLineId: string | null = null
      let ordinaryLineId: string | null = null
      let annualLineId: string | null = null

      if (savingsComponentsCents > 0) {
        const lines = []
        if (raw.certificatesCents > 0) {
          lines.push({
            accountId: savingsAccounts.memberCertificate.id,
            memberId: preview.member.id,
            debitCents: raw.certificatesCents,
            creditCents: 0,
            note: 'Devolución de Certificados de Aportación por baja',
          })
        }
        if (raw.ordinaryCents > 0) {
          lines.push({
            accountId: savingsAccounts.memberSavings.id,
            memberId: preview.member.id,
            debitCents: raw.ordinaryCents,
            creditCents: 0,
            note: 'Devolución de Ahorro Anual (ordinario) por baja',
          })
        }
        if (deductionsFromSavingsCents > 0) {
          lines.push({
            accountId: savingsAccounts.income.id,
            memberId: preview.member.id,
            debitCents: 0,
            creditCents: deductionsFromSavingsCents,
            note: 'Deducciones de liquidación: gasto administrativo y multas pendientes',
          })
        }
        if (cashFromSavingsCents > 0) {
          lines.push({
            accountId: savingsAccounts.cash.id,
            memberId: preview.member.id,
            debitCents: 0,
            creditCents: cashFromSavingsCents,
            note: `Pago neto de liquidación · ${input.paymentMethod}`,
          })
        }

        const numberOfSavingsEntries = await this.nextEntryNumberForFund(
          manager,
          savingsFund.id,
          savingsFund.code,
        )
        const created = await createJournalEntry(manager, {
          fundId: savingsFund.id,
          entryNumber: numberOfSavingsEntries,
          bookedOn: effectiveOn,
          description,
          sourceType: 'member_liquidation',
          createdBy: actorId,
          postedBy: actorId,
          lines,
        })
        savingsEntryId = created.entry.id
        savingsEntryNumber = created.entry.entryNumber
        certificateLineId =
          created.lines.find(
            (line) => line.accountId === savingsAccounts.memberCertificate!.id,
          )?.id ?? null
        ordinaryLineId =
          created.lines.find(
            (line) => line.accountId === savingsAccounts.memberSavings!.id,
          )?.id ?? null
      }

      if (loanComponentsCents > 0) {
        const lines = [
          {
            accountId: loanAccounts.voluntaryCredit.id,
            memberId: preview.member.id,
            debitCents: loanComponentsCents,
            creditCents: 0,
            note: 'Devolución de Ahorro Anual y rendimientos por baja',
          },
        ]
        if (deductionsFromLoanCents > 0) {
          lines.push({
            accountId: loanAccounts.income.id,
            memberId: preview.member.id,
            debitCents: 0,
            creditCents: deductionsFromLoanCents,
            note: 'Deducciones de liquidación: gasto administrativo y multas pendientes',
          })
        }
        if (cashFromLoanCents > 0) {
          lines.push({
            accountId: loanAccounts.cash.id,
            memberId: preview.member.id,
            debitCents: 0,
            creditCents: cashFromLoanCents,
            note: `Pago neto de liquidación · ${input.paymentMethod}`,
          })
        }

        const numberOfLoanEntries = await this.nextEntryNumberForFund(
          manager,
          loanFund.id,
          loanFund.code,
        )
        const created = await createJournalEntry(manager, {
          fundId: loanFund.id,
          entryNumber: numberOfLoanEntries,
          bookedOn: effectiveOn,
          description,
          sourceType: 'member_liquidation',
          createdBy: actorId,
          postedBy: actorId,
          lines,
        })
        loanEntryId = created.entry.id
        loanEntryNumber = created.entry.entryNumber
        annualLineId = created.lines.find((line) => line.accountId === loanAccounts.voluntaryCredit!.id)?.id ?? null
      }

      const recognizedAt = new Date()
      const savingsAccountsRows = await manager.query<
        Array<{ id: string; account_type: string }>
      >(
        `SELECT id, account_type
           FROM savings.member_savings_accounts
          WHERE member_id = $1 AND status = 'active'
          ORDER BY opened_on ASC`,
        [preview.member.id],
      )
      const accountByType = new Map(
        savingsAccountsRows.map((account) => [account.account_type, account.id]),
      )

      const entrySpecs: Array<{
        type: 'contribution_certificate' | 'ordinary_savings' | 'voluntary_credit_fund'
        cents: number
        journalLineId: string | null
        note: string
      }> = [
        {
          type: 'contribution_certificate',
          cents: raw.certificatesCents,
          journalLineId: certificateLineId,
          note: 'Liquidación de haberes · Certificados de Aportación',
        },
        {
          type: 'ordinary_savings',
          cents: raw.ordinaryCents,
          journalLineId: ordinaryLineId,
          note: 'Liquidación de haberes · Ahorro Anual (ordinario)',
        },
        {
          type: 'voluntary_credit_fund',
          cents: raw.annualTotalCents,
          journalLineId: annualLineId,
          note: 'Liquidación de haberes · Ahorro Anual y rendimientos',
        },
      ]

      for (const spec of entrySpecs) {
        if (spec.cents <= 0) continue
        const savingsAccountId = accountByType.get(spec.type)
        if (!savingsAccountId) {
          throw new AppError(
            409,
            'MEMBER_SAVINGS_ACCOUNT_MISSING',
            `El socio tiene saldo en ${spec.type} pero no una cuenta activa asociada. Regulariza la cuenta antes de liquidar.`,
          )
        }
        await manager.save(
          manager.create(SavingsEntry, {
            savingsAccountId,
            paymentAllocationId: null,
            journalLineId: spec.journalLineId,
            movementType: 'liquidation_withdrawal',
            signedAmount: toMoney(-spec.cents),
            valueDate: effectiveOn,
            recognizedAt,
            note: spec.note,
          }),
        )
      }

      await manager.query(
        `UPDATE savings.member_savings_accounts
            SET status = 'closed', closed_on = $1
          WHERE member_id = $2 AND status = 'active'`,
        [effectiveOn, preview.member.id],
      )

      // Aplicar las multas pendientes hasta el monto efectivamente descontado.
      let remainingFineCents = finesAppliedCents
      for (const fine of raw.fines) {
        if (remainingFineCents <= 0) break
        const pendingCents = Math.max(toCents(fine.pending_amount), 0)
        const appliedCents = Math.min(pendingCents, remainingFineCents)
        if (appliedCents <= 0) continue
        const newPaidCents = toCents(fine.paid_amount) + appliedCents
        const totalFineCents = toCents(fine.amount)
        const nextStatus =
          newPaidCents >= totalFineCents
            ? GovernanceFineStatus.PAID
            : GovernanceFineStatus.APPROVED
        await manager.query(
          `UPDATE governance.fines
              SET paid_amount = $1,
                  status = $2::governance.fine_status
            WHERE id = $3`,
          [toMoney(newPaidCents), nextStatus, fine.id],
        )
        remainingFineCents -= appliedCents
      }

      const previousStatus = memberLock.status
      const settlementNumber = await this.nextSettlementNumber(
        manager,
        associationId,
        effectiveOn,
      )

      const liquidation = await manager.save(
        manager.create(MemberLiquidation, {
          associationId,
          memberId: preview.member.id,
          settlementNumber,
          status: 'emitida',
          previousMemberStatus: previousStatus,
          effectiveOn,
          reason: input.reason.trim(),
          notes: input.notes?.trim() || null,
          certificatesTotal: toMoney(raw.certificatesCents),
          annualSavingsBase: toMoney(raw.annualBaseCents),
          ordinarySavingsTotal: toMoney(raw.ordinaryCents),
          annualSavingsTotal: toMoney(raw.annualSavingsTotalCents),
          rendimientosTotal: toMoney(raw.profitsCents),
          finesPendingTotal: toMoney(raw.finesCents),
          finesAppliedTotal: toMoney(finesAppliedCents),
          adminExpense: toMoney(raw.adminExpenseCents),
          adminExpenseApplied: toMoney(adminExpenseAppliedCents),
          totalHaberes: toMoney(raw.totalHaberesCents),
          totalDeductions: toMoney(appliedDeductionsCents),
          netPayable: toMoney(netPayableCents),
          paymentMethod: input.paymentMethod,
          externalReference: input.externalReference?.trim() || null,
          fineIds: raw.fines.map((fine) => fine.id),
          journalEntryIds: [savingsEntryId, loanEntryId].filter(
            (id): id is string => Boolean(id),
          ),
          savingsJournalEntryId: savingsEntryId,
          loanJournalEntryId: loanEntryId,
          liquidatedBy: context.actorUserId,
        }),
      )

      const journalIds = [savingsEntryId, loanEntryId].filter(
        (id): id is string => Boolean(id),
      )
      if (journalIds.length > 0) {
        await manager.query(
          `UPDATE finance.journal_entries
              SET source_id = $1
            WHERE id = ANY($2::uuid[])`,
          [liquidation.id, journalIds],
        )
      }

      memberLock.status = CoreMemberStatus.INACTIVO_LIQUIDADO
      memberLock.statusSince = new Date(`${effectiveOn}T00:00:00.000Z`)
      memberLock.endedOn = effectiveOn
      await manager.save(memberLock)

      await manager.save(
        manager.create(MemberStatusEvent, {
          memberId: memberLock.id,
          fromStatus: previousStatus,
          toStatus: CoreMemberStatus.INACTIVO_LIQUIDADO,
          reason: input.reason.trim().slice(0, 180),
          contributionMissesAtDecision: null,
          effectiveOn,
          decidedBy: context.actorUserId,
          recordedAt: new Date(),
          note: input.notes?.trim() || null,
        }),
      )

      return {
        liquidationId: liquidation.id,
        settlementNumber,
        memberId: preview.member.id,
        memberCode: preview.member.memberCode,
        previousStatus,
        netPayable: toMoney(netPayableCents),
        savingsEntryId,
        loanEntryId,
        savingsEntryNumber,
        loanEntryNumber,
        breakdown: preview.breakdown,
      }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'member.liquidated',
      entitySchema: 'core',
      entityTable: 'member_liquidations',
      entityId: result.liquidationId,
      after: {
        settlementNumber: result.settlementNumber,
        memberId: result.memberId,
        memberCode: result.memberCode,
        previousStatus: result.previousStatus,
        status: CoreMemberStatus.INACTIVO_LIQUIDADO,
        netPayable: result.netPayable,
        breakdown: result.breakdown,
        savingsEntryNumber: result.savingsEntryNumber,
        loanEntryNumber: result.loanEntryNumber,
      },
      reason: input.reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    await notificationsService.createForMember({
      memberId: result.memberId,
      kind: 'contributions',
      title: 'Liquidación de haberes registrada',
      message: `Se registró tu liquidación de haberes ${result.settlementNumber} por un neto de ${result.netPayable}. Tu estado de membresía es Inactivo liquidado.`,
      relatedEntityType: 'member_liquidation',
      relatedEntityId: result.liquidationId,
    })

    return this.get(associationId, result.liquidationId)
  }

  private async nextEntryNumberForFund(
    manager: EntityManager,
    fundId: string,
    fundCode: string,
  ): Promise<string> {
    return nextEntryNumber(manager, fundId, fundCode)
  }

  async get(associationId: string, liquidationId: string) {
    const rows = await AppDataSource.query<LiquidationDetailRow[]>(
      `SELECT liquidation.id,
              liquidation.settlement_number,
              liquidation.status,
              liquidation.member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              liquidation.effective_on::text AS effective_on,
              liquidation.total_haberes::text AS total_haberes,
              liquidation.total_deductions::text AS total_deductions,
              liquidation.net_payable::text AS net_payable,
              liquidation.reason,
              liquidation.created_at,
              liquidation.liquidated_by,
              association.display_name AS association_display_name,
              association.legal_name AS association_legal_name,
              association.currency,
              liquidation.previous_member_status,
              liquidation.notes,
              liquidation.certificates_total::text AS certificates_total,
              liquidation.annual_savings_base::text AS annual_savings_base,
              liquidation.ordinary_savings_total::text AS ordinary_savings_total,
              liquidation.annual_savings_total::text AS annual_savings_total,
              liquidation.rendimientos_total::text AS rendimientos_total,
              liquidation.fines_pending_total::text AS fines_pending_total,
              liquidation.fines_applied_total::text AS fines_applied_total,
              liquidation.admin_expense::text AS admin_expense,
              liquidation.admin_expense_applied::text AS admin_expense_applied,
              liquidation.payment_method,
              liquidation.external_reference,
              liquidation.fine_ids,
              liquidation.journal_entry_ids,
              liquidation.savings_journal_entry_id,
              liquidation.loan_journal_entry_id,
              member.joined_on::text AS member_joined_on,
              person.identity_type AS member_identity_type,
              person.identity_last4 AS member_identity_last4,
              member.ended_on::text AS member_ended_on,
              savings_entry.entry_number AS savings_entry_number,
              loan_entry.entry_number AS loan_entry_number
         FROM core.member_liquidations liquidation
         INNER JOIN core.members member ON member.id = liquidation.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN core.associations association ON association.id = liquidation.association_id
         LEFT JOIN finance.journal_entries savings_entry ON savings_entry.id = liquidation.savings_journal_entry_id
         LEFT JOIN finance.journal_entries loan_entry ON loan_entry.id = liquidation.loan_journal_entry_id
        WHERE liquidation.id = $1 AND liquidation.association_id = $2`,
      [liquidationId, associationId],
    )
    const row = rows[0]
    if (!row) {
      throw new AppError(404, 'LIQUIDATION_NOT_FOUND', 'La liquidación no existe en esta organización.')
    }
    return this.detailDto(row)
  }

  private detailDto(row: LiquidationDetailRow) {
    const toNum = (value: string) => Number(value).toFixed(2)
    return {
      id: row.id,
      settlementNumber: row.settlement_number,
      status: row.status,
      effectiveOn: dateOnly(row.effective_on),
      reason: row.reason,
      notes: row.notes,
      createdAt: isoDateTime(row.created_at),
      liquidatedBy: row.liquidated_by,
      association: {
        displayName: row.association_display_name,
        legalName: row.association_legal_name,
        currency: row.currency,
      },
      member: {
        id: row.member_id,
        memberCode: row.member_code,
        name: fullName(row),
        joinedOn: dateOnly(row.member_joined_on),
        endedOn: dateOnly(row.member_ended_on),
        identityType: row.member_identity_type,
        identityLast4: row.member_identity_last4,
        previousStatus: row.previous_member_status,
        status: CoreMemberStatus.INACTIVO_LIQUIDADO,
      },
      breakdown: {
        certificates: toNum(row.certificates_total),
        annualSavingsBase: toNum(row.annual_savings_base),
        ordinarySavings: toNum(row.ordinary_savings_total),
        annualSavingsTotal: toNum(row.annual_savings_total),
        rendimientos: toNum(row.rendimientos_total),
        finesPending: toNum(row.fines_pending_total),
        finesApplied: toNum(row.fines_applied_total),
        adminExpense: toNum(row.admin_expense),
        adminExpenseApplied: toNum(row.admin_expense_applied),
        totalHaberes: toNum(row.total_haberes),
        totalDeductions: toNum(row.total_deductions),
        netPayable: toNum(row.net_payable),
      },
      paymentMethod: row.payment_method,
      externalReference: row.external_reference,
      fineIds: jsonArray(row.fine_ids),
      journalEntries: [
        row.savings_journal_entry_id
          ? {
              id: row.savings_journal_entry_id,
              entryNumber: row.savings_entry_number,
              fund: 'savings',
            }
          : null,
        row.loan_journal_entry_id
          ? {
              id: row.loan_journal_entry_id,
              entryNumber: row.loan_entry_number,
              fund: 'loan',
            }
          : null,
      ].filter(Boolean),
    }
  }

  async list(associationId: string, query: ListLiquidationsQuery) {
    const params: unknown[] = [associationId]
    const clauses = ['liquidation.association_id = $1']
    if (query.memberId) {
      params.push(query.memberId)
      clauses.push(`liquidation.member_id = $${params.length}`)
    }
    const where = clauses.join(' AND ')
    const countRows = await AppDataSource.query<Array<{ total: string }>>(
      `SELECT COUNT(*)::text AS total
         FROM core.member_liquidations liquidation
        WHERE ${where}`,
      params,
    )
    const total = Number(countRows[0]?.total ?? 0)
    const rows = await AppDataSource.query<LiquidationListRow[]>(
      `SELECT liquidation.id,
              liquidation.settlement_number,
              liquidation.status,
              liquidation.member_id,
              member.member_code,
              person.given_names,
              person.family_names,
              liquidation.effective_on::text AS effective_on,
              liquidation.total_haberes::text AS total_haberes,
              liquidation.total_deductions::text AS total_deductions,
              liquidation.net_payable::text AS net_payable,
              liquidation.reason,
              liquidation.created_at,
              liquidation.liquidated_by
         FROM core.member_liquidations liquidation
         INNER JOIN core.members member ON member.id = liquidation.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
        WHERE ${where}
        ORDER BY liquidation.created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.limit, (query.page - 1) * query.limit],
    )

    return {
      data: rows.map((row) => ({
        id: row.id,
        settlementNumber: row.settlement_number,
        status: row.status,
        member: {
          id: row.member_id,
          memberCode: row.member_code,
          name: fullName(row),
        },
        effectiveOn: dateOnly(row.effective_on),
        totalHaberes: Number(row.total_haberes).toFixed(2),
        totalDeductions: Number(row.total_deductions).toFixed(2),
        netPayable: Number(row.net_payable).toFixed(2),
        reason: row.reason,
        createdAt: isoDateTime(row.created_at),
        liquidatedBy: row.liquidated_by,
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    }
  }
}

export const liquidationService = new LiquidationService()
