import { AppDataSource } from '../../config/database'
import { Association } from '../../entities'
import { AppError } from '../../utils/AppError'
import {
  centsToMoney,
  currentPeriod,
  moneyToCents,
  periodBounds,
  todayIso,
} from '../finance/finance.constants'
import { SAVINGS_COLLATERAL_PRIORITY } from '../savings/savings.constants'
import type { ReportKey, ReportQuery } from './reports.schema'

export type ReportTable = {
  columns: Array<{ key: string; label: string }>
  rows: Array<Record<string, string | number | boolean | null>>
}

type ReportRange = {
  from: string
  to: string
  period: string | null
}

type ReportOrganization = {
  id: string
  code: string
  displayName: string
  currency: string
  timezone: string
}

type ReportSection = {
  data: Record<string, unknown>
  table: ReportTable
}

export type ReportResult = {
  key: ReportKey
  generatedAt: string
  range: ReportRange
  organization: ReportOrganization
  data: Record<string, unknown>
  table: ReportTable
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

type AccountRow = {
  fund_code: string
  account_code: string
  account_name: string
  account_class: string
  normal_side: string
  debit: string
  credit: string
  balance: string
}

type ActivityRow = {
  fund_code: string
  fund_name: string
  entries: number | string
  debit: string
  credit: string
}

type LoanStatusRow = {
  status: string
  count: number | string
  original: string
  outstanding: string
  interest: string
}

type AgingRow = {
  bucket: string
  count: number | string
  amount: string
}

type DebtorRow = {
  member_id: string
  member_code: string
  name: string
  loans: number | string
  outstanding: string
  interest: string
}

type ContributionRow = {
  member_id: string
  member_code: string
  name: string
  member_status: string
  expected: string
  paid: string
  pending: string
  dues: number | string
  paid_dues: number | string
  open_dues: number | string
}

type StatusCountRow = {
  status: string
  count: number | string
}

type PremiumRow = {
  status: string
  count: number | string
  due: string
  paid: string
  outstanding: string
}

type ClaimRow = {
  status: string
  count: number | string
  requested: string
  approved: string
}

type PayoutRow = {
  status: string
  count: number | string
  amount: string
}

type FineRow = {
  status: string
  count: number | string
  amount: string
  paid: string
  outstanding: string
}

function toNumber(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function money(value: unknown): string {
  return toNumber(value).toFixed(2)
}

function integer(value: unknown): number {
  return Math.trunc(toNumber(value))
}

function percentage(part: number, total: number): string {
  if (total <= 0) return '0.00'
  return ((part / total) * 100).toFixed(2)
}

function sumField<T extends Record<string, unknown>>(rows: T[], field: keyof T): number {
  return rows.reduce((sum, row) => sum + toNumber(row[field]), 0)
}

function statusCountMap(rows: StatusCountRow[]): Record<string, number> {
  return Object.fromEntries(rows.map((row) => [row.status, integer(row.count)]))
}

function resolveRange(query: ReportQuery): ReportRange {
  if (query.period) {
    const bounds = periodBounds(query.period)
    return { from: bounds.start, to: bounds.end, period: query.period }
  }

  const from = query.from ?? `${currentPeriod()}-01`
  const to = query.to ?? todayIso()
  const sameMonth = from.slice(0, 7) === to.slice(0, 7)

  return { from, to, period: sameMonth ? from.slice(0, 7) : null }
}

class ReportsService {
  async build(
    associationId: string,
    key: ReportKey,
    query: ReportQuery,
  ): Promise<ReportResult> {
    const organization = await this.loadOrganization(associationId)
    const range = resolveRange(query)
    const section =
      key === 'summary'
        ? await this.summarySection(associationId, range)
        : await this.sectionFor(key, associationId, range)

    return {
      key,
      generatedAt: new Date().toISOString(),
      range,
      organization,
      data: section.data,
      table: section.table,
    }
  }

  private async loadOrganization(associationId: string): Promise<ReportOrganization> {
    const association = await AppDataSource.getRepository(Association).findOne({
      where: { id: associationId },
      select: {
        id: true,
        code: true,
        displayName: true,
        currency: true,
        timezone: true,
      },
    })

    if (!association) {
      throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'La organización no existe.')
    }

    return {
      id: association.id,
      code: association.code,
      displayName: association.displayName,
      currency: association.currency,
      timezone: association.timezone,
    }
  }

  private sectionFor(
    key: Exclude<ReportKey, 'summary'>,
    associationId: string,
    range: ReportRange,
  ): Promise<ReportSection> {
    switch (key) {
      case 'fund-statement':
        return this.fundStatementSection(associationId, range)
      case 'loan-portfolio':
        return this.loanPortfolioSection(associationId, range)
      case 'contributions':
        return this.contributionsSection(associationId, range)
      case 'savings-accounts':
        return this.savingsAccountsSection(associationId, range)
      case 'profit-distributions':
        return this.profitDistributionsSection(associationId, range)
      case 'receipts':
        return this.receiptsSection(associationId, range)
      case 'insurance':
        return this.insuranceSection(associationId, range)
      case 'governance':
        return this.governanceSection(associationId, range)
      default:
        throw new AppError(404, 'REPORT_NOT_FOUND', 'El reporte solicitado no existe.')
    }
  }

  private async summarySection(
    associationId: string,
    range: ReportRange,
  ): Promise<ReportSection> {
    const [funds, loans, contributions, insurance, governance] = await Promise.all([
      this.fundStatementSection(associationId, range),
      this.loanPortfolioSection(associationId, range),
      this.contributionsSection(associationId, range),
      this.insuranceSection(associationId, range),
      this.governanceSection(associationId, range),
    ])

    const fundData = funds.data as {
      totals: { totalBalance: string }
      funds: Array<{ code: string; balance: string }>
    }
    const loanData = loans.data as {
      totals: {
        loans: number
        activeLoans: number
        overdueLoans: number
        outstandingPrincipal: string
        outstandingInterest: string
        overdueAmount: string
      }
    }
    const contributionData = contributions.data as {
      totals: {
        expected: string
        paid: string
        pending: string
        collectionRate: string
      }
    }
    const insuranceData = insurance.data as {
      coverages: { total: number; byStatus: Record<string, number> }
      claims: { total: number; approved: string; byStatus: Record<string, number> }
    }
    const governanceData = governance.data as {
      meetings: { total: number }
      attendance: { total: number; rate: string }
      fines: { amount: string; collected: string; outstanding: string }
    }

    const openClaims =
      (insuranceData.claims.byStatus.submitted ?? 0) +
      (insuranceData.claims.byStatus.verifying ?? 0) +
      (insuranceData.claims.byStatus.evaluating ?? 0)

    const data = {
      financial: {
        totalFundBalance: fundData.totals.totalBalance,
        funds: fundData.funds,
      },
      credit: loanData.totals,
      savings: contributionData.totals,
      insurance: {
        activeCoverages: insuranceData.coverages.byStatus.active ?? 0,
        totalCoverages: insuranceData.coverages.total,
        claims: insuranceData.claims.total,
        openClaims,
        approvedAmount: insuranceData.claims.approved,
      },
      governance: {
        meetings: governanceData.meetings.total,
        attendanceRate: governanceData.attendance.rate,
        attendanceRecords: governanceData.attendance.total,
        finesAmount: governanceData.fines.amount,
        finesCollected: governanceData.fines.collected,
        finesOutstanding: governanceData.fines.outstanding,
      },
    }

    return {
      data,
      table: {
        columns: [
          { key: 'section', label: 'Sección' },
          { key: 'metric', label: 'Métrica' },
          { key: 'value', label: 'Valor' },
        ],
        rows: [
          { section: 'financial', metric: 'totalFundBalance', value: fundData.totals.totalBalance },
          { section: 'credit', metric: 'activeLoans', value: loanData.totals.activeLoans },
          { section: 'credit', metric: 'overdueLoans', value: loanData.totals.overdueLoans },
          {
            section: 'credit',
            metric: 'outstandingPrincipal',
            value: loanData.totals.outstandingPrincipal,
          },
          { section: 'savings', metric: 'expected', value: contributionData.totals.expected },
          { section: 'savings', metric: 'paid', value: contributionData.totals.paid },
          { section: 'savings', metric: 'pending', value: contributionData.totals.pending },
          {
            section: 'savings',
            metric: 'collectionRate',
            value: contributionData.totals.collectionRate,
          },
          {
            section: 'insurance',
            metric: 'activeCoverages',
            value: insuranceData.coverages.byStatus.active ?? 0,
          },
          { section: 'insurance', metric: 'openClaims', value: openClaims },
          {
            section: 'governance',
            metric: 'attendanceRate',
            value: governanceData.attendance.rate,
          },
          {
            section: 'governance',
            metric: 'finesOutstanding',
            value: governanceData.fines.outstanding,
          },
        ],
      },
    }
  }

  private async fundStatementSection(
    associationId: string,
    range: ReportRange,
  ): Promise<ReportSection> {
    const [funds, accounts, activity] = await Promise.all([
      AppDataSource.query<FundRow[]>(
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
      ),
      AppDataSource.query<AccountRow[]>(
        `select f.code as fund_code,
                la.code as account_code,
                la.name as account_name,
                la.account_class,
                la.normal_side,
                coalesce(sum(case when je.status = 'posted' then jl.debit else 0 end), 0)::text as debit,
                coalesce(sum(case when je.status = 'posted' then jl.credit else 0 end), 0)::text as credit,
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
         join finance.ledger_accounts la on la.fund_id = f.id
         left join finance.journal_lines jl on jl.account_id = la.id
         left join finance.journal_entries je on je.id = jl.journal_entry_id
         where f.association_id = $1
         group by f.code, la.code, la.name, la.account_class, la.normal_side
         order by f.code, la.code`,
        [associationId],
      ),
      AppDataSource.query<ActivityRow[]>(
        `select f.code as fund_code,
                f.name as fund_name,
                count(distinct je.id)::int as entries,
                coalesce(sum(jl.debit), 0)::text as debit,
                coalesce(sum(jl.credit), 0)::text as credit
         from finance.funds f
         join finance.ledger_accounts la on la.fund_id = f.id
         join finance.journal_lines jl on jl.account_id = la.id
         join finance.journal_entries je
           on je.id = jl.journal_entry_id
          and je.status = 'posted'
          and je.booked_on between $2::date and $3::date
         where f.association_id = $1
         group by f.code, f.name
         order by f.code`,
        [associationId, range.from, range.to],
      ),
    ])

    const fundItems = funds.map((fund) => ({
      id: fund.id,
      code: fund.code,
      name: fund.name,
      kind: fund.fund_kind,
      currency: fund.currency,
      restricted: fund.restricted,
      active: fund.active,
      balance: money(fund.balance),
    }))

    const totalBalance = sumField(fundItems, 'balance')
    const totalDebit = activity.reduce((sum, row) => sum + toNumber(row.debit), 0)
    const totalCredit = activity.reduce((sum, row) => sum + toNumber(row.credit), 0)

    return {
      data: {
        funds: fundItems,
        accounts: accounts.map((account) => ({
          fundCode: account.fund_code,
          code: account.account_code,
          name: account.account_name,
          class: account.account_class,
          normalSide: account.normal_side,
          debit: money(account.debit),
          credit: money(account.credit),
          balance: money(account.balance),
        })),
        journalActivity: activity.map((row) => ({
          fundCode: row.fund_code,
          fundName: row.fund_name,
          entries: integer(row.entries),
          debit: money(row.debit),
          credit: money(row.credit),
        })),
        totals: {
          totalBalance: totalBalance.toFixed(2),
          debitInRange: totalDebit.toFixed(2),
          creditInRange: totalCredit.toFixed(2),
        },
      },
      table: {
        columns: [
          { key: 'code', label: 'Fondo' },
          { key: 'name', label: 'Nombre' },
          { key: 'kind', label: 'Tipo' },
          { key: 'balance', label: 'Saldo' },
        ],
        rows: fundItems.map((fund) => ({
          code: fund.code,
          name: fund.name,
          kind: fund.kind,
          balance: fund.balance,
        })),
      },
    }
  }

  private async loanPortfolioSection(
    associationId: string,
    _range: ReportRange,
  ): Promise<ReportSection> {
    const [byStatus, aging, topDebtors] = await Promise.all([
      AppDataSource.query<LoanStatusRow[]>(
        `select l.status,
                count(*)::int as count,
                coalesce(sum(l.principal_original), 0)::text as original,
                coalesce(sum(l.principal_outstanding), 0)::text as outstanding,
                coalesce(sum(l.interest_outstanding), 0)::text as interest
         from credit.loans l
         join core.members m on m.id = l.member_id
         where m.association_id = $1
         group by l.status
         order by l.status`,
        [associationId],
      ),
      AppDataSource.query<AgingRow[]>(
        `select case
                  when li.due_on >= current_date then 'current'
                  when current_date - li.due_on <= 30 then '1_30'
                  when current_date - li.due_on <= 60 then '31_60'
                  when current_date - li.due_on <= 90 then '61_90'
                  else 'over_90'
                end as bucket,
                count(*)::int as count,
                coalesce(sum(li.planned_payment - li.paid_principal - li.paid_interest), 0)::text as amount
         from credit.loan_installments li
         join credit.loans l on l.id = li.loan_id
         join core.members m on m.id = l.member_id
         where m.association_id = $1
           and li.status in ('pending', 'partial', 'overdue')
         group by bucket
         order by bucket`,
        [associationId],
      ),
      AppDataSource.query<DebtorRow[]>(
        `select m.id as member_id,
                m.member_code,
                trim(p.given_names || ' ' || p.family_names) as name,
                count(l.id)::int as loans,
                coalesce(sum(l.principal_outstanding), 0)::text as outstanding,
                coalesce(sum(l.interest_outstanding), 0)::text as interest
         from credit.loans l
         join core.members m on m.id = l.member_id
         join core.persons p on p.id = m.person_id
         where m.association_id = $1
           and l.status in ('active', 'overdue')
         group by m.id, m.member_code, p.given_names, p.family_names
         order by sum(l.principal_outstanding) desc
         limit 10`,
        [associationId],
      ),
    ])

    const statusItems = byStatus.map((row) => ({
      status: row.status,
      loans: integer(row.count),
      originalPrincipal: money(row.original),
      outstandingPrincipal: money(row.outstanding),
      outstandingInterest: money(row.interest),
    }))

    const activeLoans =
      (statusItems.find((item) => item.status === 'active')?.loans ?? 0) +
      (statusItems.find((item) => item.status === 'overdue')?.loans ?? 0)
    const overdueLoans = statusItems.find((item) => item.status === 'overdue')?.loans ?? 0
    const overdueAmount = aging
      .filter((row) => row.bucket !== 'current')
      .reduce((sum, row) => sum + toNumber(row.amount), 0)

    return {
      data: {
        totals: {
          loans: statusItems.reduce((sum, item) => sum + item.loans, 0),
          activeLoans,
          overdueLoans,
          originalPrincipal: sumField(statusItems, 'originalPrincipal').toFixed(2),
          outstandingPrincipal: sumField(statusItems, 'outstandingPrincipal').toFixed(2),
          outstandingInterest: sumField(statusItems, 'outstandingInterest').toFixed(2),
          overdueInstallments: aging
            .filter((row) => row.bucket !== 'current')
            .reduce((sum, row) => sum + integer(row.count), 0),
          overdueAmount: overdueAmount.toFixed(2),
        },
        byStatus: statusItems,
        aging: aging.map((row) => ({
          bucket: row.bucket,
          installments: integer(row.count),
          amount: money(row.amount),
        })),
        topDebtors: topDebtors.map((row) => ({
          memberId: row.member_id,
          memberCode: row.member_code,
          name: row.name,
          loans: integer(row.loans),
          outstandingPrincipal: money(row.outstanding),
          outstandingInterest: money(row.interest),
        })),
      },
      table: {
        columns: [
          { key: 'status', label: 'Estado' },
          { key: 'loans', label: 'Préstamos' },
          { key: 'originalPrincipal', label: 'Capital original' },
          { key: 'outstandingPrincipal', label: 'Capital pendiente' },
          { key: 'outstandingInterest', label: 'Interés pendiente' },
        ],
        rows: statusItems,
      },
    }
  }

  private async contributionsSection(
    associationId: string,
    range: ReportRange,
  ): Promise<ReportSection> {
    const periodFrom = range.from.slice(0, 7)
    const periodTo = range.to.slice(0, 7)

    const rows = await AppDataSource.query<ContributionRow[]>(
      `select m.id as member_id,
              m.member_code,
              trim(p.given_names || ' ' || p.family_names) as name,
              m.status as member_status,
              coalesce(sum(cd.expected_amount), 0)::text as expected,
              coalesce(sum(cd.paid_amount), 0)::text as paid,
              coalesce(sum(cd.expected_amount - cd.paid_amount), 0)::text as pending,
              count(cd.id)::int as dues,
              count(cd.id) filter (where cd.status = 'paid')::int as paid_dues,
              count(cd.id) filter (where cd.status in ('pending', 'partial', 'overdue'))::int as open_dues
       from core.members m
       join core.persons p on p.id = m.person_id
       left join savings.contribution_dues cd
         on cd.member_id = m.id
        and cd.period_key between $2 and $3
       where m.association_id = $1
       group by m.id, m.member_code, p.given_names, p.family_names, m.status
       order by m.member_code`,
      [associationId, periodFrom, periodTo],
    )

    const memberRows = rows.map((row) => ({
      memberId: row.member_id,
      memberCode: row.member_code,
      name: row.name,
      memberStatus: row.member_status,
      expected: money(row.expected),
      paid: money(row.paid),
      pending: money(row.pending),
      dues: integer(row.dues),
      paidDues: integer(row.paid_dues),
      openDues: integer(row.open_dues),
    }))

    const expected = sumField(memberRows, 'expected')
    const paid = sumField(memberRows, 'paid')
    const pending = sumField(memberRows, 'pending')

    return {
      data: {
        periodFrom,
        periodTo,
        totals: {
          members: memberRows.length,
          expected: expected.toFixed(2),
          paid: paid.toFixed(2),
          pending: pending.toFixed(2),
          collectionRate: percentage(paid, expected),
          membersWithPending: memberRows.filter((row) => Number(row.pending) > 0).length,
        },
        rows: memberRows,
      },
      table: {
        columns: [
          { key: 'memberCode', label: 'Código' },
          { key: 'name', label: 'Socio' },
          { key: 'memberStatus', label: 'Estado' },
          { key: 'expected', label: 'Esperado' },
          { key: 'paid', label: 'Pagado' },
          { key: 'pending', label: 'Pendiente' },
          { key: 'openDues', label: 'Obligaciones abiertas' },
        ],
        rows: memberRows,
      },
    }
  }

  private async savingsAccountsSection(
    associationId: string,
    range: ReportRange,
  ): Promise<ReportSection> {
    const rows = await AppDataSource.query<
      Array<{
        member_id: string
        member_code: string
        name: string
        member_status: string
        certificates: string
        ordinary: string
        voluntary: string
        outstanding: string
      }>
    >(
      `WITH balances AS (
         SELECT account.member_id,
                COALESCE(SUM(entry.signed_amount) FILTER (
                  WHERE account.account_type = 'contribution_certificate'
                ), 0)::text AS certificates,
                COALESCE(SUM(entry.signed_amount) FILTER (
                  WHERE account.account_type = 'ordinary_savings'
                ), 0)::text AS ordinary,
                COALESCE(SUM(entry.signed_amount) FILTER (
                  WHERE account.account_type = 'voluntary_credit_fund'
                ), 0)::text AS voluntary
           FROM savings.member_savings_accounts account
           LEFT JOIN savings.savings_entries entry
             ON entry.savings_account_id = account.id
            AND entry.value_date <= $2::date
          GROUP BY account.member_id
       ),
       loans AS (
         SELECT member_id, COALESCE(SUM(principal_outstanding), 0)::text AS outstanding
           FROM credit.loans
          WHERE status IN ('active', 'overdue')
          GROUP BY member_id
       )
       SELECT member.id AS member_id,
              member.member_code,
              trim(person.given_names || ' ' || person.family_names) AS name,
              member.status AS member_status,
              COALESCE(balances.certificates, '0') AS certificates,
              COALESCE(balances.ordinary, '0') AS ordinary,
              COALESCE(balances.voluntary, '0') AS voluntary,
              COALESCE(loans.outstanding, '0') AS outstanding
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
         LEFT JOIN balances ON balances.member_id = member.id
         LEFT JOIN loans ON loans.member_id = member.id
        WHERE member.association_id = $1
        ORDER BY member.member_code`,
      [associationId, range.to],
    )

    const memberRows = rows.map((row) => {
      const balances: Record<string, number> = {
        contribution_certificate: Math.max(moneyToCents(row.certificates), 0),
        ordinary_savings: Math.max(moneyToCents(row.ordinary), 0),
        voluntary_credit_fund: Math.max(moneyToCents(row.voluntary), 0),
      }
      let remaining = Math.max(moneyToCents(row.outstanding), 0)
      const blocked: Record<string, number> = {
        contribution_certificate: 0,
        ordinary_savings: 0,
        voluntary_credit_fund: 0,
      }

      for (const type of SAVINGS_COLLATERAL_PRIORITY) {
        if (remaining <= 0) break
        const amount = Math.min(balances[type] ?? 0, remaining)
        blocked[type] = amount
        remaining -= amount
      }

      const total = Object.values(balances).reduce((sum, value) => sum + value, 0)
      const blockedTotal = Object.values(blocked).reduce((sum, value) => sum + value, 0)

      return {
        memberId: row.member_id,
        memberCode: row.member_code,
        name: row.name,
        memberStatus: row.member_status,
        certificates: centsToMoney(balances.contribution_certificate ?? 0),
        ordinary: centsToMoney(balances.ordinary_savings ?? 0),
        voluntary: centsToMoney(balances.voluntary_credit_fund ?? 0),
        total: centsToMoney(total),
        blocked: centsToMoney(blockedTotal),
        available: centsToMoney(Math.max(total - blockedTotal, 0)),
      }
    })

    return {
      data: {
        asOf: range.to,
        totals: {
          members: memberRows.length,
          certificates: sumField(memberRows, 'certificates').toFixed(2),
          ordinary: sumField(memberRows, 'ordinary').toFixed(2),
          voluntary: sumField(memberRows, 'voluntary').toFixed(2),
          total: sumField(memberRows, 'total').toFixed(2),
          blocked: sumField(memberRows, 'blocked').toFixed(2),
          available: sumField(memberRows, 'available').toFixed(2),
        },
        rows: memberRows,
      },
      table: {
        columns: [
          { key: 'memberCode', label: 'Código' },
          { key: 'name', label: 'Socio' },
          { key: 'memberStatus', label: 'Estado' },
          { key: 'certificates', label: 'Certificados' },
          { key: 'ordinary', label: 'Ahorro ordinario' },
          { key: 'voluntary', label: 'Fondo voluntario' },
          { key: 'total', label: 'Total' },
          { key: 'blocked', label: 'Bloqueado' },
          { key: 'available', label: 'Disponible' },
        ],
        rows: memberRows,
      },
    }
  }

  private async profitDistributionsSection(
    associationId: string,
    range: ReportRange,
  ): Promise<ReportSection> {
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
        allocations: number | string
        paid_interest: string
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
              COUNT(allocation.id)::int AS allocations,
              COALESCE(SUM(allocation.allocated_amount), 0)::text AS paid_interest
         FROM finance.profit_distribution_batches batch
         LEFT JOIN finance.profit_distribution_allocations allocation
           ON allocation.batch_id = batch.id
        WHERE batch.association_id = $1
          AND batch.period_key BETWEEN $2 AND $3
        GROUP BY batch.id
        ORDER BY batch.period_key DESC, batch.posted_at DESC`,
      [associationId, range.from.slice(0, 7), range.to.slice(0, 7)],
    )

    const items = rows.map((row) => ({
      batchNumber: row.batch_number,
      period: row.period_key,
      totalAmount: money(row.total_amount),
      distributedAmount: money(row.distributed_amount),
      totalWeight: row.total_weight,
      allocations: integer(row.allocations),
      status: row.status,
      postedAt: row.posted_at
        ? new Date(row.posted_at).toISOString().slice(0, 10)
        : null,
    }))

    return {
      data: {
        totals: {
          batches: items.length,
          totalAmount: sumField(items, 'totalAmount').toFixed(2),
          distributedAmount: sumField(items, 'distributedAmount').toFixed(2),
          allocations: items.reduce((sum, item) => sum + item.allocations, 0),
        },
        rows: items,
      },
      table: {
        columns: [
          { key: 'batchNumber', label: 'Lote' },
          { key: 'period', label: 'Período' },
          { key: 'totalAmount', label: 'Monto total' },
          { key: 'distributedAmount', label: 'Distribuido' },
          { key: 'totalWeight', label: 'Peso total' },
          { key: 'allocations', label: 'Socios' },
          { key: 'status', label: 'Estado' },
          { key: 'postedAt', label: 'Fecha' },
        ],
        rows: items,
      },
    }
  }

  private async receiptsSection(
    associationId: string,
    range: ReportRange,
  ): Promise<ReportSection> {
    const rows = await AppDataSource.query<
      Array<{
        receipt_number: string
        received_on: string
        member_code: string
        member_name: string
        fund_code: string
        payment_kind: string
        medio_pago: string
        capital_amount: string
        interest_amount: string
        penalty_amount: string
        gross_amount: string
        status: string
      }>
    >(
      `SELECT receipt.receipt_number,
              receipt.received_on::text AS received_on,
              member.member_code,
              trim(person.given_names || ' ' || person.family_names) AS member_name,
              fund.code AS fund_code,
              receipt.payment_kind,
              receipt.medio_pago,
              receipt.capital_amount::text AS capital_amount,
              receipt.interest_amount::text AS interest_amount,
              receipt.penalty_amount::text AS penalty_amount,
              receipt.gross_amount::text AS gross_amount,
              receipt.status
         FROM finance.payment_receipts receipt
         INNER JOIN core.members member ON member.id = receipt.member_id
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN finance.funds fund ON fund.id = receipt.fund_id
        WHERE receipt.association_id = $1
          AND receipt.received_on BETWEEN $2::date AND $3::date
        ORDER BY receipt.received_on DESC, receipt.receipt_number DESC`,
      [associationId, range.from, range.to],
    )

    const items = rows.map((row) => ({
      receiptNumber: row.receipt_number,
      receivedOn: row.received_on,
      memberCode: row.member_code,
      memberName: row.member_name,
      fund: row.fund_code,
      paymentKind: row.payment_kind,
      medioPago: row.medio_pago,
      capital: money(row.capital_amount),
      interest: money(row.interest_amount),
      penalty: money(row.penalty_amount),
      amount: money(row.gross_amount),
      status: row.status,
    }))

    return {
      data: {
        totals: {
          receipts: items.length,
          amount: sumField(items, 'amount').toFixed(2),
          capital: sumField(items, 'capital').toFixed(2),
          interest: sumField(items, 'interest').toFixed(2),
          penalty: sumField(items, 'penalty').toFixed(2),
          cash: items
            .filter((item) => item.medioPago === 'EFECTIVO')
            .reduce((sum, item) => sum + Number(item.amount), 0)
            .toFixed(2),
          transfer: items
            .filter((item) => item.medioPago === 'TRANSFERENCIA')
            .reduce((sum, item) => sum + Number(item.amount), 0)
            .toFixed(2),
        },
        rows: items,
      },
      table: {
        columns: [
          { key: 'receiptNumber', label: 'Comprobante' },
          { key: 'receivedOn', label: 'Fecha' },
          { key: 'memberCode', label: 'Código' },
          { key: 'memberName', label: 'Socio' },
          { key: 'fund', label: 'Fondo' },
          { key: 'paymentKind', label: 'Tipo' },
          { key: 'medioPago', label: 'Medio de pago' },
          { key: 'capital', label: 'Capital' },
          { key: 'interest', label: 'Interés' },
          { key: 'penalty', label: 'Penalidad' },
          { key: 'amount', label: 'Total' },
          { key: 'status', label: 'Estado' },
        ],
        rows: items,
      },
    }
  }

  private async insuranceSection(
    associationId: string,
    range: ReportRange,
  ): Promise<ReportSection> {
    const [programRows, coverageRows, premiumRows, claimRows, payoutRows] =
      await Promise.all([
        AppDataSource.query<Array<{ count: number | string }>>(
          `select count(*)::int as count
           from insurance.programs
           where association_id = $1 and active = true`,
          [associationId],
        ),
        AppDataSource.query<StatusCountRow[]>(
          `select mc.status, count(*)::int as count
           from insurance.member_coverages mc
           join core.members m on m.id = mc.member_id
           where m.association_id = $1
           group by mc.status
           order by mc.status`,
          [associationId],
        ),
        AppDataSource.query<PremiumRow[]>(
          `select po.status,
                  count(*)::int as count,
                  coalesce(sum(po.amount_due), 0)::text as due,
                  coalesce(sum(po.amount_paid), 0)::text as paid,
                  coalesce(sum(po.amount_due - po.amount_paid), 0)::text as outstanding
           from insurance.premium_obligations po
           join insurance.member_coverages mc on mc.id = po.coverage_id
           join core.members m on m.id = mc.member_id
           where m.association_id = $1
             and po.due_on between $2::date and $3::date
           group by po.status
           order by po.status`,
          [associationId, range.from, range.to],
        ),
        AppDataSource.query<ClaimRow[]>(
          `select bc.status,
                  count(*)::int as count,
                  coalesce(sum(bc.requested_amount), 0)::text as requested,
                  coalesce(sum(bc.approved_amount), 0)::text as approved
           from insurance.benefit_claims bc
           join core.members m on m.id = bc.member_id
           where m.association_id = $1
             and bc.reported_on between $2::date and $3::date
           group by bc.status
           order by bc.status`,
          [associationId, range.from, range.to],
        ),
        AppDataSource.query<PayoutRow[]>(
          `select cp.status,
                  count(*)::int as count,
                  coalesce(sum(cp.amount), 0)::text as amount
           from insurance.claim_payouts cp
           join insurance.benefit_claims bc on bc.id = cp.claim_id
           join core.members m on m.id = bc.member_id
           where m.association_id = $1
             and bc.reported_on between $2::date and $3::date
           group by cp.status
           order by cp.status`,
          [associationId, range.from, range.to],
        ),
      ])

    const premiumItems = premiumRows.map((row) => ({
      status: row.status,
      count: integer(row.count),
      due: money(row.due),
      paid: money(row.paid),
      outstanding: money(row.outstanding),
    }))
    const claimItems = claimRows.map((row) => ({
      status: row.status,
      count: integer(row.count),
      requested: money(row.requested),
      approved: money(row.approved),
    }))
    const payoutItems = payoutRows.map((row) => ({
      status: row.status,
      count: integer(row.count),
      amount: money(row.amount),
    }))

    return {
      data: {
        activePrograms: integer(programRows[0]?.count),
        coverages: {
          total: coverageRows.reduce((sum, row) => sum + integer(row.count), 0),
          byStatus: statusCountMap(coverageRows),
          items: coverageRows.map((row) => ({
            status: row.status,
            count: integer(row.count),
          })),
        },
        premiums: {
          totalDue: sumField(premiumItems, 'due').toFixed(2),
          totalPaid: sumField(premiumItems, 'paid').toFixed(2),
          outstanding: sumField(premiumItems, 'outstanding').toFixed(2),
          byStatus: premiumItems,
        },
        claims: {
          total: claimItems.reduce((sum, item) => sum + item.count, 0),
          requested: sumField(claimItems, 'requested').toFixed(2),
          approved: sumField(claimItems, 'approved').toFixed(2),
          byStatus: statusCountMap(claimRows),
          items: claimItems,
        },
        payouts: {
          total: sumField(payoutItems, 'amount').toFixed(2),
          byStatus: payoutItems,
        },
      },
      table: {
        columns: [
          { key: 'status', label: 'Estado del reclamo' },
          { key: 'count', label: 'Reclamos' },
          { key: 'requested', label: 'Solicitado' },
          { key: 'approved', label: 'Aprobado' },
        ],
        rows: claimItems,
      },
    }
  }

  private async governanceSection(
    associationId: string,
    range: ReportRange,
  ): Promise<ReportSection> {
    const [meetingRows, attendanceRows, justificationRows, fineRows] =
      await Promise.all([
        AppDataSource.query<StatusCountRow[]>(
          `select mt.status, count(*)::int as count
           from governance.meetings mt
           where mt.association_id = $1
             and mt.starts_at >= $2::date
             and mt.starts_at < ($3::date + interval '1 day')
           group by mt.status
           order by mt.status`,
          [associationId, range.from, range.to],
        ),
        AppDataSource.query<StatusCountRow[]>(
          `select ar.status, count(*)::int as count
           from governance.attendance_records ar
           join governance.meetings mt on mt.id = ar.meeting_id
           where mt.association_id = $1
             and mt.starts_at >= $2::date
             and mt.starts_at < ($3::date + interval '1 day')
           group by ar.status
           order by ar.status`,
          [associationId, range.from, range.to],
        ),
        AppDataSource.query<StatusCountRow[]>(
          `select mj.status, count(*)::int as count
           from governance.meeting_justifications mj
           join governance.meetings mt on mt.id = mj.meeting_id
           where mt.association_id = $1
             and mt.starts_at >= $2::date
             and mt.starts_at < ($3::date + interval '1 day')
           group by mj.status
           order by mj.status`,
          [associationId, range.from, range.to],
        ),
        AppDataSource.query<FineRow[]>(
          `select f.status,
                  count(*)::int as count,
                  coalesce(sum(f.amount), 0)::text as amount,
                  coalesce(sum(f.paid_amount), 0)::text as paid,
                  coalesce(sum(f.amount - f.paid_amount), 0)::text as outstanding
           from governance.fines f
           join governance.meetings mt on mt.id = f.meeting_id
           where mt.association_id = $1
             and mt.starts_at >= $2::date
             and mt.starts_at < ($3::date + interval '1 day')
           group by f.status
           order by f.status`,
          [associationId, range.from, range.to],
        ),
      ])

    const fineItems = fineRows.map((row) => ({
      status: row.status,
      count: integer(row.count),
      amount: money(row.amount),
      paid: money(row.paid),
      outstanding: money(row.outstanding),
    }))

    const attendance = statusCountMap(attendanceRows)
    const attendanceTotal = Object.values(attendance).reduce((sum, count) => sum + count, 0)
    const present = attendance.present ?? 0
    const fineAmount = sumField(fineItems, 'amount')
    const finePaid = sumField(fineItems, 'paid')
    const fineOutstanding = sumField(fineItems, 'outstanding')

    return {
      data: {
        meetings: {
          total: meetingRows.reduce((sum, row) => sum + integer(row.count), 0),
          byStatus: statusCountMap(meetingRows),
          items: meetingRows.map((row) => ({
            status: row.status,
            count: integer(row.count),
          })),
        },
        attendance: {
          total: attendanceTotal,
          present,
          rate: percentage(present, attendanceTotal),
          byStatus: attendance,
          items: attendanceRows.map((row) => ({
            status: row.status,
            count: integer(row.count),
          })),
        },
        justifications: {
          total: justificationRows.reduce((sum, row) => sum + integer(row.count), 0),
          byStatus: statusCountMap(justificationRows),
          items: justificationRows.map((row) => ({
            status: row.status,
            count: integer(row.count),
          })),
        },
        fines: {
          amount: fineAmount.toFixed(2),
          collected: finePaid.toFixed(2),
          outstanding: fineOutstanding.toFixed(2),
          collectionRate: percentage(finePaid, fineAmount),
          byStatus: fineItems,
        },
      },
      table: {
        columns: [
          { key: 'status', label: 'Estado de multa' },
          { key: 'count', label: 'Multas' },
          { key: 'amount', label: 'Monto' },
          { key: 'paid', label: 'Pagado' },
          { key: 'outstanding', label: 'Pendiente' },
        ],
        rows: fineItems,
      },
    }
  }
}

export const reportsService = new ReportsService()
