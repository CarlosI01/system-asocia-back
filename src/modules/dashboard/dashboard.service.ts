import { AppDataSource } from '../../config/database'
import {
  Activity,
  Association,
  AuditEvent,
  BenefitClaim,
  ContributionDue,
  Loan,
  LoanApplication,
  LoanInstallment,
  Member,
  MemberCoverage,
  Program,
} from '../../entities'
import {
  CoreMemberStatus,
  CreditInstallmentStatus,
  CreditLoanStatus,
  InsuranceClaimStatus,
} from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { adminExpenseService } from '../admin-expenses/admin-expenses.service'
import { centsToMoney, moneyToCents } from '../finance/finance.constants'

const PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/

export type DashboardInicioSummary = {
  generatedAt: string
  /** Suma del ahorro neto de los movimientos de Ahorro Mensual. */
  soloAhorroIntocable: string
  /** Gasto administrativo retenido en los pagos de Ahorro Mensual. */
  gastosAdministrativos: string
  /** Aportes iniciales - capital desembolsado + capital recuperado. */
  fondoDisponibleCreditos: string
  /** Capital + intereses pagados en créditos. */
  totalConIntereses: string
  /** Intereses pagados de todos los créditos. */
  soloInteresesGenerados: string
  breakdown: {
    aportesIniciales: string
    capitalDesembolsado: string
    capitalRecuperado: string
    movimientosAhorroMensual: number
    pagosCredito: number
  }
}

type FundRow = {
  id: string
  code: string
  name: string
  fund_kind: string
  currency: string
  restricted: boolean
  active: boolean
  balance: string
}

type CountRow = {
  status: string
  count: string
}

type ActivityItem = {
  type: 'audit' | 'activity'
  id: string
  title: string
  detail: string | null
  status: string
  occurredAt: string
}

function toInt(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
}

function toMoney(value: unknown): string {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed.toFixed(2) : '0.00'
}

function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7)
}

class DashboardService {
  async summary(associationId: string, rawPeriod?: string) {
    const period = rawPeriod ?? currentPeriod()

    if (!PERIOD_PATTERN.test(period)) {
      throw new AppError(
        422,
        'INVALID_PERIOD',
        'El período debe tener el formato YYYY-MM (por ejemplo 2026-11).',
      )
    }

    const association = await AppDataSource.getRepository(Association).findOne({
      where: { id: associationId },
    })

    if (!association) {
      throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'La organización no existe.')
    }

    const [
      memberStatusRows,
      newMembers,
      dueRow,
      savingsBalanceRow,
      fundRows,
      loanRow,
      applicationRows,
      overdueInstallmentRow,
      coverageRows,
      claimRows,
      activePrograms,
      auditEvents,
      activities,
      adminExpensesSummary,
    ] = await Promise.all([
      this.memberStatusCounts(associationId),
      this.newMembersInPeriod(associationId, period),
      this.contributionsForPeriod(associationId, period),
      this.savingsBalance(associationId),
      this.fundBalances(associationId),
      this.loanTotals(associationId),
      this.applicationCounts(associationId),
      this.overdueInstallmentTotals(associationId),
      this.coverageCounts(associationId),
      this.claimCounts(associationId),
      AppDataSource.getRepository(Program).count({
        where: { associationId, active: true },
      }),
      AppDataSource.getRepository(AuditEvent).find({
        where: { associationId },
        order: { occurredAt: 'DESC' },
        take: 8,
      }),
      AppDataSource.getRepository(Activity).find({
        where: { associationId },
        order: { createdAt: 'DESC' },
        take: 5,
      }),
      adminExpenseService.summary(associationId),
    ])

    const memberByStatus = new Map(
      memberStatusRows.map((row) => [row.status, toInt(row.count)]),
    )
    const countStatus = (status: CoreMemberStatus): number => memberByStatus.get(status) ?? 0

    const members = {
      total: memberStatusRows.reduce((sum, row) => sum + toInt(row.count), 0),
      active: countStatus(CoreMemberStatus.ACTIVE),
      warning: countStatus(CoreMemberStatus.WARNING),
      suspended: countStatus(CoreMemberStatus.SUSPENDED),
      withdrawn: countStatus(CoreMemberStatus.WITHDRAWN),
      deceased: countStatus(CoreMemberStatus.DECEASED),
      newInPeriod: newMembers,
    }

    const expected = Number(dueRow?.expected ?? 0)
    const paid = Number(dueRow?.paid ?? 0)
    const pendingContributions = Math.max(expected - paid, 0)
    const pendingDues =
      toInt(dueRow?.pending) + toInt(dueRow?.partial) + toInt(dueRow?.overdue)

    const savings = {
      period,
      expectedInPeriod: toMoney(expected),
      collectedInPeriod: toMoney(paid),
      pendingInPeriod: toMoney(pendingContributions),
      pendingDues,
      overdueDues: toInt(dueRow?.overdue),
      balance: toMoney(savingsBalanceRow?.balance),
      balances: {
        certificates: toMoney(savingsBalanceRow?.certificates),
        ordinary: toMoney(savingsBalanceRow?.ordinary),
        voluntary: toMoney(savingsBalanceRow?.voluntary),
      },
    }

    const fundItems = fundRows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      kind: row.fund_kind,
      currency: row.currency,
      restricted: row.restricted,
      active: row.active,
      balance: toMoney(row.balance),
    }))

    const funds = {
      totalBalance: toMoney(
        fundItems.reduce((sum, fund) => sum + Number(fund.balance), 0),
      ),
      items: fundItems,
    }

    const applicationsByStatus = Object.fromEntries(
      applicationRows.map((row) => [row.status, toInt(row.count)]),
    )

    const credit = {
      totalLoans: toInt(loanRow?.total),
      activeLoans: toInt(loanRow?.active),
      overdueLoans: toInt(loanRow?.overdue),
      settledLoans: toInt(loanRow?.settled),
      totalPrincipal: toMoney(loanRow?.totalPrincipal),
      outstandingPrincipal: toMoney(loanRow?.outstandingPrincipal),
      outstandingInterest: toMoney(loanRow?.outstandingInterest),
      overdueInstallments: toInt(overdueInstallmentRow?.count),
      overdueAmount: toMoney(overdueInstallmentRow?.amount),
      applications: {
        total: Object.values(applicationsByStatus).reduce(
          (sum, count) => sum + Number(count),
          0,
        ),
        byStatus: applicationsByStatus,
      },
    }

    const coveragesByStatus = Object.fromEntries(
      coverageRows.map((row) => [row.status, toInt(row.count)]),
    )
    const claimsByStatus = Object.fromEntries(
      claimRows.map((row) => [row.status, toInt(row.count)]),
    )
    const totalClaims = claimRows.reduce((sum, row) => sum + toInt(row.count), 0)
    const openClaims =
      toInt(claimsByStatus[InsuranceClaimStatus.SUBMITTED]) +
      toInt(claimsByStatus[InsuranceClaimStatus.VERIFYING]) +
      toInt(claimsByStatus[InsuranceClaimStatus.EVALUATING])
    const approvedClaimsAmount = claimRows
      .filter(
        (row) =>
          row.status === InsuranceClaimStatus.APPROVED ||
          row.status === InsuranceClaimStatus.PAID,
      )
      .reduce((sum, row) => sum + Number(row.approvedAmount ?? 0), 0)

    const insurance = {
      activeCoverages: coveragesByStatus['active'] ?? 0,
      coveragesByStatus,
      activePrograms,
      claims: {
        total: totalClaims,
        open: openClaims,
        approvedAmount: toMoney(approvedClaimsAmount),
        byStatus: claimsByStatus,
      },
    }

    const alerts: Array<{
      code: string
      severity: 'warning' | 'critical'
      count: number
      message: string
    }> = []

    if (pendingDues > 0) {
      alerts.push({
        code: 'CONTRIBUTIONS_PENDING',
        severity: 'warning',
        count: pendingDues,
        message: `${pendingDues} obligación(es) de aportación pendientes en ${period}.`,
      })
    }

    if (members.warning > 0) {
      alerts.push({
        code: 'MEMBERS_WARNING',
        severity: 'warning',
        count: members.warning,
        message: `${members.warning} socio(s) en estado de advertencia.`,
      })
    }

    if (credit.overdueLoans > 0) {
      alerts.push({
        code: 'LOANS_OVERDUE',
        severity: 'critical',
        count: credit.overdueLoans,
        message: `${credit.overdueLoans} crédito(s) en mora.`,
      })
    }

    if (credit.overdueInstallments > 0) {
      alerts.push({
        code: 'INSTALLMENTS_OVERDUE',
        severity: 'critical',
        count: credit.overdueInstallments,
        message: `${credit.overdueInstallments} cuota(s) vencidas por ${credit.overdueAmount}.`,
      })
    }

    if (openClaims > 0) {
      alerts.push({
        code: 'CLAIMS_OPEN',
        severity: 'warning',
        count: openClaims,
        message: `${openClaims} reclamo(s) de seguro en revisión.`,
      })
    }

    const auditItems: ActivityItem[] = auditEvents.map((event) => ({
      type: 'audit',
      id: event.id,
      title: event.eventType,
      detail: `${event.entitySchema}.${event.entityTable}`,
      status: event.outcome,
      occurredAt: event.occurredAt.toISOString(),
    }))

    const activityItems: ActivityItem[] = activities.map((activity) => ({
      type: 'activity',
      id: activity.id,
      title: activity.title,
      detail: activity.detail,
      status: activity.status,
      occurredAt: (activity.dueAt ?? activity.createdAt).toISOString(),
    }))

    const recentActivity = [...auditItems, ...activityItems]
      .sort((left, right) => right.occurredAt.localeCompare(left.occurredAt))
      .slice(0, 10)

    return {
      period,
      generatedAt: new Date().toISOString(),
      organization: {
        id: association.id,
        code: association.code,
        displayName: association.displayName,
        currency: association.currency,
        timezone: association.timezone,
      },
      members,
      savings,
      funds,
      credit,
      insurance,
      adminExpenses: {
        collected: adminExpensesSummary.totalCollected,
        spent: adminExpensesSummary.totalSpent,
        available: adminExpensesSummary.availableBalance,
      },
      alerts,
      recentActivity,
    }
  }

  /**
   * Resumen contable ligero del Panel de Inicio.
   * Delega todas las sumas a PostgreSQL (SUM/COALESCE) y las ejecuta en
   * paralelo para evitar traer movimientos a memoria.
   */
  async getDashboardSummary(associationId: string): Promise<DashboardInicioSummary> {
    const [
      association,
      ahorroRows,
      adminFeeRows,
      creditPaymentRows,
      initialContributionRows,
      disbursementRows,
    ] = await Promise.all([
      AppDataSource.getRepository(Association).findOne({
        where: { id: associationId },
        select: { id: true },
      }),
      AppDataSource.query<
        Array<{ total: string; count: string }>
      >(
        `SELECT COALESCE(SUM(entry.signed_amount), 0)::text AS total,
                COUNT(*)::text AS count
           FROM savings.savings_entries entry
           INNER JOIN savings.member_savings_accounts account
             ON account.id = entry.savings_account_id
           INNER JOIN core.members member
             ON member.id = account.member_id
          WHERE member.association_id = $1
            AND account.account_type IN ('contribution_certificate', 'ordinary_savings')
            AND entry.movement_type IN (
              'contribution',
              'contribution_reversal',
              'deposit',
              'withdrawal'
            )`,
        [associationId],
      ),
      AppDataSource.query<Array<{ total: string }>>(
        `SELECT COALESCE(SUM(receipt.admin_fee_amount), 0)::text AS total
           FROM finance.payment_receipts receipt
          WHERE receipt.association_id = $1
            AND receipt.status = 'confirmed'
            AND receipt.payment_kind IN ('savings_contribution', 'savings_deposit')`,
        [associationId],
      ),
      AppDataSource.query<
        Array<{
          capital: string
          total_with_interest: string
          interest: string
          count: string
        }>
      >(
        `SELECT COALESCE(SUM(receipt.capital_amount), 0)::text AS capital,
                COALESCE(SUM(receipt.capital_amount + receipt.interest_amount), 0)::text AS total_with_interest,
                COALESCE(SUM(receipt.interest_amount), 0)::text AS interest,
                COUNT(*)::text AS count
           FROM finance.payment_receipts receipt
          WHERE receipt.association_id = $1
            AND receipt.status = 'confirmed'
            AND receipt.payment_kind = 'loan_payment'`,
        [associationId],
      ),
      AppDataSource.query<Array<{ total: string }>>(
        `SELECT COALESCE(SUM(initial.total_amount), 0)::text AS total
           FROM finance.member_initial_contributions initial
          WHERE initial.association_id = $1`,
        [associationId],
      ),
      AppDataSource.query<Array<{ total: string }>>(
        `SELECT COALESCE(SUM(disbursement.amount), 0)::text AS total
           FROM finance.disbursements disbursement
           INNER JOIN finance.funds fund
             ON fund.id = disbursement.fund_id
          WHERE fund.association_id = $1
            AND disbursement.kind = 'loan_disbursement'
            AND disbursement.status = 'executed'`,
        [associationId],
      ),
    ])

    if (!association) {
      throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'La organización no existe.')
    }

    const ahorroRow = ahorroRows[0]
    const adminFeeRow = adminFeeRows[0]
    const creditPaymentRow = creditPaymentRows[0]
    const initialContributionRow = initialContributionRows[0]
    const disbursementRow = disbursementRows[0]

    const aportesIniciales = toMoney(initialContributionRow?.total ?? 0)
    const capitalDesembolsado = toMoney(disbursementRow?.total ?? 0)
    const capitalRecuperado = toMoney(creditPaymentRow?.capital ?? 0)
    const fondoDisponibleCreditos = centsToMoney(
      moneyToCents(aportesIniciales) -
        moneyToCents(capitalDesembolsado) +
        moneyToCents(capitalRecuperado),
    )

    return {
      generatedAt: new Date().toISOString(),
      soloAhorroIntocable: toMoney(ahorroRow?.total ?? 0),
      gastosAdministrativos: toMoney(adminFeeRow?.total ?? 0),
      fondoDisponibleCreditos,
      totalConIntereses: toMoney(creditPaymentRow?.total_with_interest ?? 0),
      soloInteresesGenerados: toMoney(creditPaymentRow?.interest ?? 0),
      breakdown: {
        aportesIniciales,
        capitalDesembolsado,
        capitalRecuperado,
        movimientosAhorroMensual: toInt(ahorroRow?.count),
        pagosCredito: toInt(creditPaymentRow?.count),
      },
    }
  }

  private memberStatusCounts(associationId: string): Promise<CountRow[]> {
    return AppDataSource.getRepository(Member)
      .createQueryBuilder('member')
      .select('member.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('member.associationId = :associationId', { associationId })
      .groupBy('member.status')
      .getRawMany<CountRow>()
  }

  private newMembersInPeriod(associationId: string, period: string): Promise<number> {
    return AppDataSource.getRepository(Member)
      .createQueryBuilder('member')
      .where('member.associationId = :associationId', { associationId })
      .andWhere("to_char(member.joined_on, 'YYYY-MM') = :period", { period })
      .getCount()
  }

  private contributionsForPeriod(
    associationId: string,
    period: string,
  ): Promise<Record<string, string> | undefined> {
    return AppDataSource.getRepository(ContributionDue)
      .createQueryBuilder('due')
      .innerJoin('due.member', 'member')
      .select('COALESCE(SUM(due.expectedAmount), 0)', 'expected')
      .addSelect('COALESCE(SUM(due.paidAmount), 0)', 'paid')
      .addSelect(
        `COUNT(*) FILTER (WHERE (
          CASE
            WHEN due.status IN ('waived', 'cancelled') THEN due.status::text
            WHEN due.paid_amount > 0 AND due.paid_amount >= due.expected_amount THEN 'paid'
            WHEN CURRENT_DATE <= due.due_on THEN 'pending'
            ELSE 'overdue'
          END
        ) = 'pending')`,
        'pending',
      )
      .addSelect('0', 'partial')
      .addSelect(
        `COUNT(*) FILTER (WHERE (
          CASE
            WHEN due.status IN ('waived', 'cancelled') THEN due.status::text
            WHEN due.paid_amount > 0 AND due.paid_amount >= due.expected_amount THEN 'paid'
            WHEN CURRENT_DATE <= due.due_on THEN 'pending'
            ELSE 'overdue'
          END
        ) = 'overdue')`,
        'overdue',
      )
      .where('member.associationId = :associationId', { associationId })
      .andWhere('due.periodKey = :period', { period })
      .getRawOne<Record<string, string>>()
  }

  private async savingsBalance(
    associationId: string,
  ): Promise<Record<string, string> | undefined> {
    const rows = await AppDataSource.query<
      Array<{
        certificates: string
        ordinary: string
        voluntary: string
        balance: string
      }>
    >(
      `SELECT COALESCE(SUM(entry.signed_amount) FILTER (
                WHERE account.account_type = 'contribution_certificate'
              ), 0)::text AS certificates,
              COALESCE(SUM(entry.signed_amount) FILTER (
                WHERE account.account_type = 'ordinary_savings'
              ), 0)::text AS ordinary,
              COALESCE(SUM(entry.signed_amount) FILTER (
                WHERE account.account_type = 'voluntary_credit_fund'
              ), 0)::text AS voluntary,
              COALESCE(SUM(entry.signed_amount), 0)::text AS balance
         FROM savings.savings_entries entry
         INNER JOIN savings.member_savings_accounts account
           ON account.id = entry.savings_account_id
         INNER JOIN core.members member ON member.id = account.member_id
        WHERE member.association_id = $1`,
      [associationId],
    )

    return rows[0]
  }

  private async fundBalances(associationId: string): Promise<FundRow[]> {
    return AppDataSource.query<FundRow[]>(
      `select f.id,
              f.code,
              f.name,
              f.fund_kind,
              f.currency,
              f.restricted,
              f.active,
              coalesce(sum(
                case
                  when je.status = 'posted' then
                    case
                      when la.normal_side = 'debit' then jl.debit - jl.credit
                      else jl.credit - jl.debit
                    end
                  else 0
                end
              ), 0)::text as balance
       from finance.funds f
       left join finance.ledger_accounts la on la.fund_id = f.id
       left join finance.journal_lines jl on jl.account_id = la.id
       left join finance.journal_entries je on je.id = jl.journal_entry_id
       where f.association_id = $1
       group by f.id, f.code, f.name, f.fund_kind, f.currency, f.restricted, f.active
       order by f.code`,
      [associationId],
    )
  }

  private loanTotals(associationId: string): Promise<Record<string, string> | undefined> {
    return AppDataSource.getRepository(Loan)
      .createQueryBuilder('loan')
      .innerJoin('loan.member', 'member')
      .select('COUNT(*)', 'total')
      .addSelect(`COUNT(*) FILTER (WHERE loan.status = '${CreditLoanStatus.ACTIVE}')`, 'active')
      .addSelect(
        `COUNT(*) FILTER (WHERE loan.status = '${CreditLoanStatus.OVERDUE}')`,
        'overdue',
      )
      .addSelect(
        `COUNT(*) FILTER (WHERE loan.status = '${CreditLoanStatus.SETTLED}')`,
        'settled',
      )
      .addSelect('COALESCE(SUM(loan.principal_original), 0)', 'totalPrincipal')
      .addSelect('COALESCE(SUM(loan.principal_outstanding), 0)', 'outstandingPrincipal')
      .addSelect('COALESCE(SUM(loan.interest_outstanding), 0)', 'outstandingInterest')
      .where('member.associationId = :associationId', { associationId })
      .getRawOne<Record<string, string>>()
  }

  private applicationCounts(associationId: string): Promise<CountRow[]> {
    return AppDataSource.getRepository(LoanApplication)
      .createQueryBuilder('application')
      .innerJoin('application.member', 'member')
      .select('application.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('member.associationId = :associationId', { associationId })
      .groupBy('application.status')
      .getRawMany<CountRow>()
  }

  private overdueInstallmentTotals(
    associationId: string,
  ): Promise<Record<string, string> | undefined> {
    return AppDataSource.getRepository(LoanInstallment)
      .createQueryBuilder('installment')
      .innerJoin('installment.loan', 'loan')
      .innerJoin('loan.member', 'member')
      .select('COUNT(*)', 'count')
      .addSelect(
        'COALESCE(SUM(installment.planned_payment - installment.paid_principal - installment.paid_interest), 0)',
        'amount',
      )
      .where('member.associationId = :associationId', { associationId })
      .andWhere('installment.status = :overdue', {
        overdue: CreditInstallmentStatus.OVERDUE,
      })
      .getRawOne<Record<string, string>>()
  }

  private coverageCounts(associationId: string): Promise<CountRow[]> {
    return AppDataSource.getRepository(MemberCoverage)
      .createQueryBuilder('coverage')
      .innerJoin('coverage.member', 'member')
      .select('coverage.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .where('member.associationId = :associationId', { associationId })
      .groupBy('coverage.status')
      .getRawMany<CountRow>()
  }

  private claimCounts(associationId: string): Promise<
    Array<{ status: string; count: string; approvedAmount: string }>
  > {
    return AppDataSource.getRepository(BenefitClaim)
      .createQueryBuilder('claim')
      .innerJoin('claim.member', 'member')
      .select('claim.status', 'status')
      .addSelect('COUNT(*)', 'count')
      .addSelect('COALESCE(SUM(claim.approved_amount), 0)', 'approvedAmount')
      .where('member.associationId = :associationId', { associationId })
      .groupBy('claim.status')
      .getRawMany()
  }
}

export const dashboardService = new DashboardService()
