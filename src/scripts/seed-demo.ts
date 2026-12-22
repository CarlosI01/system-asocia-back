import 'reflect-metadata'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { addDaysIso, addMonthsIso } from '../modules/credit/credit.constants'

process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'warn'

/**
 * Seed de demostración seguro e idempotente.
 *
 * Usa la API real en un servidor efímero para que todas las operaciones pasen
 * por las mismas validaciones, transacciones de libro mayor, auditoría e
 * idempotencia que usa el frontend. Se puede ejecutar varias veces: las
 * aportaciones y movimientos usan claves deterministas, y el resto de recursos
 * se buscan por sus claves naturales antes de crearse.
 */

type Json = any
type ApiResult = { data: Json; meta?: Json; [key: string]: Json }

class SeedApiError extends Error {
  readonly status: number
  readonly code: string
  readonly body: unknown

  constructor(status: number, code: string, message: string, body: unknown) {
    super(message)
    this.name = 'SeedApiError'
    this.status = status
    this.code = code
    this.body = body
  }
}

const BASE_USERS = [
  { email: 'admin@asocia.local', password: 'Admin1234', role: 'admin', label: 'Administrador' },
  { email: 'tesorero@asocia.local', password: 'Asocia2026', role: 'treasurer', label: 'Tesorero' },
  { email: 'socio@asocia.demo.ec', password: 'Asocia2026', role: 'member', label: 'Socio' },
] as const

const DEMO_MEMBERS = [
  {
    key: 'maria',
    givenNames: 'María Fernanda',
    familyNames: 'Cedeño Vera',
    email: 'demo.maria@asocia.local',
    identityNumber: '1710000001',
    phone: '+593 99 100 0001',
    birthDate: '1990-04-18',
    joinedOn: '2025-01-15',
    status: 'active',
    creditAmount: '900.00',
  },
  {
    key: 'carlos',
    givenNames: 'Carlos Andrés',
    familyNames: 'Mendoza Ruiz',
    email: 'demo.carlos@asocia.local',
    identityNumber: '1710000002',
    phone: '+593 99 100 0002',
    birthDate: '1987-09-02',
    joinedOn: '2025-02-10',
    status: 'active',
    creditAmount: '1200.00',
  },
  {
    key: 'ana',
    givenNames: 'Ana Lucía',
    familyNames: 'Torres Salazar',
    email: 'demo.ana@asocia.local',
    identityNumber: '1710000003',
    phone: '+593 99 100 0003',
    birthDate: '1993-11-27',
    joinedOn: '2025-03-05',
    status: 'active',
    creditAmount: '600.00',
  },
  {
    key: 'jorge',
    givenNames: 'Jorge Luis',
    familyNames: 'Paredes Molina',
    email: 'demo.jorge@asocia.local',
    identityNumber: '1710000004',
    phone: '+593 99 100 0004',
    birthDate: '1985-06-14',
    joinedOn: '2025-04-12',
    status: 'active',
    creditAmount: null,
  },
  {
    key: 'patricia',
    givenNames: 'Patricia Elena',
    familyNames: 'Rojas Benítez',
    email: 'demo.patricia@asocia.local',
    identityNumber: '1710000005',
    phone: '+593 99 100 0005',
    birthDate: '1991-02-09',
    joinedOn: '2025-05-20',
    status: 'active',
    creditAmount: null,
  },
  {
    key: 'retirado',
    givenNames: 'Ricardo',
    familyNames: 'Retirado Demo',
    email: 'demo.retirado@asocia.local',
    identityNumber: '1710000006',
    phone: '+593 99 100 0006',
    birthDate: '1980-12-01',
    joinedOn: '2025-01-10',
    status: 'withdrawn',
    creditAmount: null,
  },
] as const

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function currentPeriod(): string {
  return new Date().toISOString().slice(0, 7)
}

function monthsAgoPeriod(months: number): string {
  const date = new Date()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() - months)
  return date.toISOString().slice(0, 7)
}

function isoDateTime(date: string, hour = 17): string {
  return `${date}T${String(hour).padStart(2, '0')}:00:00.000Z`
}

function money(value: number | string): string {
  return Number(value).toFixed(2)
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80)
}

async function main(): Promise<void> {
  const { AppDataSource } = await import('../config/database')
  const { createApp } = await import('../app')
  const { auditService } = await import('../modules/audit/audit.service')
  const { ensureDefaultAssociation } = await import('../modules/auth/bootstrap.service')
  const { ensureFinanceCatalog } = await import('../modules/finance/finance.bootstrap')
  const { ContributionPlan, AuditEvent, MemberNotification } = await import('../entities')

  await AppDataSource.initialize()

  const app = createApp()
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const baseUrl = `http://127.0.0.1:${port}/api/v1`
  const today = todayIso()
  const period = currentPeriod()

  async function api(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<ApiResult> {
    const requestHeaders: Record<string, string> = { Accept: 'application/json', ...headers }
    if (token) requestHeaders.Authorization = `Bearer ${token}`
    if (body !== undefined) requestHeaders['Content-Type'] = 'application/json'

    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    })

    const text = await response.text()
    let payload: Json = null
    try {
      payload = text ? JSON.parse(text) : null
    } catch {
      payload = text
    }

    if (!response.ok) {
      const code = payload?.code ?? `HTTP_${response.status}`
      const message = payload?.message ?? payload?.detail ?? response.statusText
      throw new SeedApiError(response.status, code, message, payload)
    }

    return (payload ?? {}) as ApiResult
  }

  function log(step: string): void {
    console.log(`+ ${step}`)
  }

  try {
    // Catálogo base por si el seed principal aún no se ejecutó.
    await AppDataSource.transaction(async (manager) => {
      const association = await ensureDefaultAssociation(manager)
      await ensureFinanceCatalog(manager, association.id)
    })

    const login = await api('POST', '/auth/login', undefined, {
      email: 'admin@asocia.local',
      password: 'Admin1234',
    })
    const adminToken: string = login.accessToken
    const associationId: string = login.user.associationId
    const adminUserId: string = login.user.id
    log('Sesión administrativa iniciada')

    const baseMemberRows: Array<{ id: string; email: string }> = await AppDataSource.query(
      `SELECT member.id, users.email_normalized AS email
         FROM core.members member
         INNER JOIN auth.users users ON users.person_id = member.person_id
        WHERE member.association_id = $1
          AND users.email_normalized = ANY($2::varchar[])`,
      [associationId, BASE_USERS.map((user) => user.email)],
    )
    const baseMemberByEmail = new Map(baseMemberRows.map((row) => [row.email, row.id]))

    async function findMemberByEmail(email: string): Promise<Json | null> {
      const result = await api(
        'GET',
        `/members?search=${encodeURIComponent(email)}&limit=100`,
        adminToken,
      )
      return (
        (result.data as Json[]).find(
          (member) => String(member.primaryEmail ?? '').toLowerCase() === email.toLowerCase(),
        ) ?? null
      )
    }

    async function changeMemberStatus(
      memberId: string,
      status: string,
      version: number,
      reason: string,
    ): Promise<void> {
      await api('PATCH', `/members/${memberId}/status`, adminToken, {
        status,
        reason,
        effectiveOn: today,
        version,
      })
    }

    type DemoMember = {
      id: string
      memberCode: string
      name: string
      givenNames: string
      familyNames: string
      email: string
      status: string
      version: number
    }

    async function ensureDemoMember(spec: (typeof DEMO_MEMBERS)[number]): Promise<DemoMember> {
      const existing = await findMemberByEmail(spec.email)
      if (existing) {
        let status = existing.status as string
        let version = Number(existing.version)
        if (status !== spec.status) {
          await changeMemberStatus(
            existing.id,
            spec.status,
            version,
            '[Demo] Ajuste de estado del escenario de demostración',
          )
          const refreshed = await findMemberByEmail(spec.email)
          status = refreshed?.status ?? spec.status
          version = Number(refreshed?.version ?? version + 1)
        }
        return {
          id: existing.id,
          memberCode: existing.memberCode,
          name: existing.name,
          givenNames: existing.givenNames ?? spec.givenNames,
          familyNames: existing.familyNames ?? spec.familyNames,
          email: spec.email,
          status,
          version,
        }
      }

      const created = await api('POST', '/members', adminToken, {
        givenNames: spec.givenNames,
        familyNames: spec.familyNames,
        email: spec.email,
        phone: spec.phone,
        address: 'Dirección de demostración, Quito',
        identityType: 'cedula',
        identityNumber: spec.identityNumber,
        birthDate: spec.birthDate,
        joinedOn: spec.joinedOn,
        status: 'active',
        reason: '[Demo] Alta de socio para escenario de prueba',
        note: 'Datos ficticios del seed de demostración',
      })

      let detail = created.data
      let status = detail.member.status as string
      let version = Number(detail.member.version)

      if (spec.status !== 'active') {
        await changeMemberStatus(
          detail.member.id,
          spec.status,
          version,
          '[Demo] Baja solicitada en el escenario de demostración',
        )
        const refreshed = await api('GET', `/members/${detail.member.id}`, adminToken)
        detail = refreshed.data
        status = detail.member.status
        version = Number(detail.member.version)
      }

      return {
        id: detail.member.id,
        memberCode: detail.member.memberCode,
        name: detail.person.name,
        givenNames: detail.person.givenNames,
        familyNames: detail.person.familyNames,
        email: spec.email,
        status,
        version,
      }
    }

    const demoMembers = new Map<string, DemoMember>()
    for (const spec of DEMO_MEMBERS) {
      const member = await ensureDemoMember(spec)
      demoMembers.set(spec.key, member)
      log(`Socio ${member.memberCode} · ${member.name} (${member.status})`)
    }

    const socioMemberId = baseMemberByEmail.get('socio@asocia.demo.ec')
    if (!socioMemberId) {
      throw new Error('No se encontró el socio vinculado a socio@asocia.demo.ec')
    }

    // El socio base del seed es la cuenta que usa el Portal del Socio. Se le
    // da antigüedad y movimientos suficientes para que el escenario real
    // (elegibilidad, préstamo, seguro y reuniones) sea coherente al probarlo.
    const baseDetail = await api('GET', `/members/${socioMemberId}`, adminToken)
    const baseMember: DemoMember = {
      id: baseDetail.data.member.id,
      memberCode: baseDetail.data.member.memberCode,
      name: baseDetail.data.person.name,
      givenNames: baseDetail.data.person.givenNames,
      familyNames: baseDetail.data.person.familyNames,
      email: 'socio@asocia.demo.ec',
      status: baseDetail.data.member.status,
      version: Number(baseDetail.data.member.version),
    }
    await AppDataSource.query(
      `UPDATE core.members
          SET joined_on = $2::date
        WHERE id = $1
          AND joined_on > ($2::date - INTERVAL '6 months')`,
      [socioMemberId, '2025-01-15'],
    )

    // Plan histórico para poder registrar aportaciones de los últimos meses.
    const planRepository = AppDataSource.getRepository(ContributionPlan)
    let legacyPlan = await planRepository.findOne({
      where: { associationId, code: 'DEMO-LEGACY' },
    })
    if (!legacyPlan) {
      legacyPlan = await planRepository.save(
        planRepository.create({
          associationId,
          code: 'DEMO-LEGACY',
          amount: '25.00',
          dueDay: 1,
          graceDays: 5,
          effectiveFrom: '2025-01-01',
          effectiveTo: null,
          refundable: true,
          status: 'active',
        }),
      )
      log('Plan de aportación histórico DEMO-LEGACY')
    }

    // Fondos iniciales con saldo y asientos cuadrados.
    const treasurySeed = [
      { key: 'demo-treasury-loan', fund: 'loan', amount: '5000.00', description: '[Demo] Capital inicial del fondo de crédito' },
      { key: 'demo-treasury-insurance', fund: 'insurance', amount: '1000.00', description: '[Demo] Caja inicial del fondo de seguro' },
      { key: 'demo-treasury-fine', fund: 'fine', amount: '300.00', description: '[Demo] Caja inicial del fondo de multas' },
      { key: 'demo-treasury-savings', fund: 'savings', amount: '500.00', description: '[Demo] Caja inicial del fondo de ahorro' },
    ]
    for (const movement of treasurySeed) {
      await api(
        'POST',
        '/treasury/movements',
        adminToken,
        {
          fund: movement.fund,
          type: 'deposit',
          amount: movement.amount,
          description: movement.description,
          occurredAt: today,
          method: 'cash',
        },
        { 'Idempotency-Key': movement.key },
      )
    }
    log('Fondos iniciales y asientos de tesorería')

    const previousPeriods = [1, 2, 3, 4, 5, 6].map(monthsAgoPeriod)

    async function recordContribution(
      member: DemoMember | { id: string; memberCode: string; email: string },
      contributionPeriod: string,
      amount: string,
    ): Promise<void> {
      const key = `demo-contrib-${slug(member.email)}-${contributionPeriod}-${amount}`
      const paidAt =
        contributionPeriod === period
          ? today
          : `${contributionPeriod}-${contributionPeriod === '2026-02' ? '15' : '15'}`
      try {
        await api(
          'POST',
          '/savings/contributions',
          adminToken,
          {
            memberId: member.id,
            period: contributionPeriod,
            amount,
            method: 'cash',
            paidAt,
            note: '[Demo] Aportación del escenario de demostración',
          },
          { 'Idempotency-Key': key },
        )
      } catch (error) {
        if (error instanceof SeedApiError && error.code === 'CONTRIBUTION_EXCEEDS_PENDING') {
          console.log(`= Aportación ya cubierta: ${member.memberCode} ${contributionPeriod}`)
          return
        }
        throw error
      }
    }

    const creditMembers = ['maria', 'carlos', 'ana']
      .map((key) => demoMembers.get(key))
      .filter((member): member is DemoMember => Boolean(member))

    for (const member of creditMembers) {
      for (const pastPeriod of previousPeriods) {
        await recordContribution(member, pastPeriod, '25.00')
      }
    }
    for (const key of ['jorge', 'patricia']) {
      const member = demoMembers.get(key)
      if (!member) continue
      for (const pastPeriod of previousPeriods.slice(0, 2)) {
        await recordContribution(member, pastPeriod, '25.00')
      }
    }

    // Aportaciones históricas del socio que inicia sesión en el portal.
    for (const pastPeriod of previousPeriods) {
      await recordContribution(baseMember, pastPeriod, '25.00')
    }

    // Aportaciones del período actual: Ahorro Mensual completo de USD 25.00.
    if (demoMembers.get('maria')) await recordContribution(demoMembers.get('maria')!, period, '25.00')
    if (demoMembers.get('carlos')) await recordContribution(demoMembers.get('carlos')!, period, '25.00')
    if (demoMembers.get('ana')) await recordContribution(demoMembers.get('ana')!, period, '25.00')
    if (demoMembers.get('jorge')) await recordContribution(demoMembers.get('jorge')!, period, '25.00')
    if (demoMembers.get('patricia')) await recordContribution(demoMembers.get('patricia')!, period, '25.00')
    await recordContribution(
      { id: socioMemberId, memberCode: 'AS-002', email: 'socio@asocia.demo.ec' },
      period,
      '25.00',
    )
    log('Aportaciones del Ahorro Mensual del período registradas')

    // Políticas de crédito.
    const policyDefinitions = [
      {
        code: 'DEMO-CRED-A',
        name: 'Crédito Comunitario A',
        description: '[Demo] Línea para capital de trabajo y necesidades personales.',
        maxAmount: '3000.00',
        rate: '2.000000',
      },
      {
        code: 'DEMO-CRED-B',
        name: 'Crédito Emergente B',
        description: '[Demo] Línea de emergencia con plazo corto.',
        maxAmount: '2000.00',
        rate: '1.500000',
      },
    ]

    async function listPolicies(): Promise<Json[]> {
      const result = await api('GET', '/credit/policies', adminToken)
      return result.data as Json[]
    }

    for (const policy of policyDefinitions) {
      const existing = (await listPolicies()).find((item) => item.code === policy.code)
      if (existing) continue

      await api('POST', '/credit/policies', adminToken, {
        code: policy.code,
        name: policy.name,
        description: policy.description,
        active: true,
        effectiveFrom: '2025-01-01',
        minMembershipMonths: 6,
        minContributionMonths: 6,
        contributionLookbackMonths: 12,
        maxPendingContributionPeriods: 5,
        maxMissedContributionPeriods: 5,
        maxActiveLoans: 2,
        minAmount: '100.00',
        maxAmount: policy.maxAmount,
        minTermMonths: 3,
        maxTermMonths: 24,
        interestRatePercent: policy.rate,
        interestRatePeriod: 'monthly',
        rateConvention: 'nominal',
        amortizationMethod: 'french',
        paymentFrequencyMonths: 1,
        limitBySavings: false,
        savingsMultiplier: null,
        limitByPaymentCapacity: false,
        paymentCapacityRatio: '0.300000',
        limitByHistory: false,
        firstCreditLimitRatio: '0.750000',
        lateHistoryLimitRatio: '0.500000',
        requireGuarantor: false,
        allowPrepayment: true,
        blockIfLoanOverdue: false,
        requiresSeparateApproval: true,
      })
      log(`Política ${policy.code}`)
    }

    const policyList = await listPolicies()
    const policyA = policyList.find((item) => item.code === 'DEMO-CRED-A')?.policy
    const policyB = policyList.find((item) => item.code === 'DEMO-CRED-B')?.policy
    if (!policyA || !policyB) throw new Error('No se pudieron crear las políticas demo')

    async function findApplication(memberId: string, purpose: string): Promise<Json | null> {
      const result = await api(
        'GET',
        `/credit/applications?memberId=${memberId}&limit=100`,
        adminToken,
      )
      return (
        (result.data as Json[]).find((application) => application.purpose === purpose) ?? null
      )
    }

    async function findLoan(memberId: string): Promise<Json | null> {
      const result = await api('GET', `/loans?memberId=${memberId}&limit=100`, adminToken)
      const loan = (result.data as Json[]).find((item) => item.member.id === memberId)
      return loan ?? null
    }

    async function ensureApplication(
      member: DemoMember,
      policyId: string,
      amount: string,
      purpose: string,
    ): Promise<Json> {
      const existing = await findApplication(member.id, purpose)
      if (existing) return existing
      const created = await api('POST', '/credit/applications', adminToken, {
        memberId: member.id,
        policyId,
        amount,
        termMonths: 12,
        purpose,
        submit: true,
        documentIds: [],
        observations: '[Demo] Solicitud generada por seed:demo',
      })
      return created.data
    }

    async function evaluateApplication(application: Json, amount: string): Promise<Json> {
      let current = application
      if (['draft', 'documents_required', 'submitted'].includes(current.status)) {
        current = (
          await api('POST', `/credit/applications/${current.id}/evaluate`, adminToken, {
            note: '[Demo] Evaluación de elegibilidad',
          })
        ).data
      }
      if (current.status === 'evaluating') {
        current = (
          await api('POST', `/credit/applications/${current.id}/recommendation`, adminToken, {
            recommendation: 'favorable',
            note: '[Demo] Recomendación favorable del comité',
            recommendedAmount: amount,
          })
        ).data
      }
      if (current.status === 'recommended') {
        current = (
          await api('POST', `/credit/applications/${current.id}/decision`, adminToken, {
            decision: 'approve',
            note: '[Demo] Aprobación del comité',
            amountApproved: amount,
          })
        ).data
      }
      return current
    }

    async function recommendApplicationOnly(
      application: Json,
      amount: string,
    ): Promise<Json> {
      let current = application
      if (['draft', 'documents_required', 'submitted'].includes(current.status)) {
        current = (
          await api('POST', `/credit/applications/${current.id}/evaluate`, adminToken, {
            note: '[Demo] Evaluación de elegibilidad',
          })
        ).data
      }
      if (current.status === 'evaluating') {
        current = (
          await api('POST', `/credit/applications/${current.id}/recommendation`, adminToken, {
            recommendation: 'favorable',
            note: '[Demo] Recomendación favorable pendiente de decisión',
            recommendedAmount: amount,
          })
        ).data
      }
      return current
    }

    async function ensureDisbursedLoan(
      member: DemoMember,
      policyId: string,
      amount: string,
      purpose: string,
      disbursementDate: string,
      idempotencyKey: string,
    ): Promise<Json> {
      const existingLoan = await findLoan(member.id)
      if (existingLoan) return existingLoan

      let application = await ensureApplication(member, policyId, amount, purpose)
      application = await evaluateApplication(application, amount)

      if (application.status === 'approved') {
        const result = await api(
          'POST',
          `/credit/applications/${application.id}/disburse`,
          adminToken,
          {
            disbursementDate,
            method: 'cash',
            idempotencyKey,
          },
          { 'Idempotency-Key': idempotencyKey },
        )
        return result.data
      }

      const loan = await findLoan(member.id)
      if (loan) return loan
      throw new Error(`La solicitud ${application.applicationCode} no llegó a aprobada (${application.status})`)
    }

    const maria = demoMembers.get('maria')!
    const carlos = demoMembers.get('carlos')!
    const ana = demoMembers.get('ana')!
    const jorge = demoMembers.get('jorge')!
    const patricia = demoMembers.get('patricia')!

    const loanCurrent = await ensureDisbursedLoan(
      maria,
      policyA.id,
      '900.00',
      '[Demo] Préstamo al día con una cuota pagada',
      addMonthsIso(today, -1),
      'demo-disburse-maria',
    )
    log(`Préstamo al día ${loanCurrent.loanNumber}`)

    const loanOverdue = await ensureDisbursedLoan(
      carlos,
      policyA.id,
      '1200.00',
      '[Demo] Préstamo con cuotas vencidas',
      addMonthsIso(today, -4),
      'demo-disburse-carlos',
    )
    log(`Préstamo en mora ${loanOverdue.loanNumber}`)

    const loanPortal = await ensureDisbursedLoan(
      baseMember,
      policyA.id,
      '500.00',
      '[Demo] Préstamo del socio que usa el Portal',
      addMonthsIso(today, -1),
      'demo-disburse-socio-portal',
    )
    log(`Préstamo del socio del portal ${loanPortal.loanNumber}`)

    // Pago de la primera cuota del préstamo al día.
    const currentLoanDetail = await api('GET', `/loans/${loanCurrent.id}`, adminToken)
    const currentLoan = currentLoanDetail.data
    if ((currentLoan.receipts ?? []).length === 0) {
      const firstInstallment = (currentLoan.installments ?? []).find(
        (installment: Json) => installment.status !== 'paid',
      )
      if (firstInstallment) {
        await api(
          'POST',
          `/loans/${loanCurrent.id}/payments`,
          adminToken,
          {
            amount: firstInstallment.plannedPayment,
            method: 'cash',
            paidAt: today,
            note: '[Demo] Pago de la primera cuota',
          },
          { 'Idempotency-Key': `demo-loan-payment-${loanCurrent.id}-1` },
        )
        log('Primera cuota pagada del préstamo al día')
      }
    }

    // Devengos del préstamo vencido para que aparezca listo para cobrar.
    await api('POST', `/loans/${loanOverdue.id}/accruals/simulate`, adminToken, {
      cutoffDate: today,
    })
    await AppDataSource.query(
      `UPDATE credit.loan_installments
          SET status = 'overdue'
        WHERE loan_id = $1
          AND due_on < CURRENT_DATE
          AND status = 'pending'`,
      [loanOverdue.id],
    )
    log('Devengos y cuotas vencidas del préstamo en mora')

    // Solicitud en recomendación, lista para que el frontend apruebe.
    let pendingApplication = await ensureApplication(
      ana,
      policyB.id,
      '600.00',
      '[Demo] Solicitud pendiente de aprobación',
    )
    pendingApplication = await recommendApplicationOnly(pendingApplication, '600.00')
    log(`Solicitud ${pendingApplication.applicationCode} en estado ${pendingApplication.status}`)

    // Seguro: plan, pólizas, beneficiarios y reclamo pendiente.
    async function ensureCoveragePlan(): Promise<Json> {
      const result = await api('GET', '/insurance/coverages?includeVersions=true', adminToken)
      const existing = (result.data as Json[]).find((plan) => plan.code === 'DEMO-VIDA')
      if (existing) return existing

      const created = await api('POST', '/insurance/coverages', adminToken, {
        code: 'DEMO-VIDA',
        name: 'Seguro de Vida Demo',
        coverageKind: 'life',
        administratorType: 'internal',
        active: true,
        effectiveFrom: '2025-01-01',
        premiumMode: 'one_time',
        paymentTrigger: 'enrollment',
        premiumAmountType: 'fixed',
        premiumAmount: '0.00',
        fixedDeathBenefit: '10000.00',
        coverageDurationMonths: 12,
        debtReliefEnabled: false,
        conditions: { coverageAmount: '10000.00', event: 'death' },
      })
      return created.data
    }

    const coveragePlan = await ensureCoveragePlan()
    const programVersionId = coveragePlan.currentVersion?.id
    if (!programVersionId) throw new Error('El plan de seguro no tiene versión vigente')
    log(`Plan de seguro ${coveragePlan.code}`)

    async function listPoliciesForMember(memberId: string): Promise<Json[]> {
      const result = await api(
        'GET',
        `/insurance/policies?memberId=${memberId}&limit=100`,
        adminToken,
      )
      return result.data as Json[]
    }

    async function ensureInsurancePolicy(member: DemoMember): Promise<Json> {
      const existing = (await listPoliciesForMember(member.id)).find(
        (policy) => policy.program?.code === 'DEMO-VIDA' && policy.status === 'active',
      )
      if (existing) return existing

      const created = await api('POST', '/insurance/policies', adminToken, {
        memberId: member.id,
        programVersionId,
        startsOn: addMonthsIso(today, -1),
        status: 'active',
      })
      return created.data
    }

    async function ensureBeneficiaries(member: DemoMember): Promise<void> {
      const result = await api(
        'GET',
        `/insurance/beneficiaries?memberId=${member.id}`,
        adminToken,
      )
      if ((result.data as Json[]).length > 0) return

      const beneficiaries = [
        {
          givenNames: 'Familiar',
          familyNames: `Uno ${member.familyNames.split(' ')[0] ?? 'Demo'}`,
          relationship: 'cónyuge',
          allocationPercent: '50.00',
          identityNumber: `179000${member.memberCode.replace(/\D/g, '').padStart(4, '0')}`,
        },
        {
          givenNames: 'Familiar',
          familyNames: `Dos ${member.familyNames.split(' ')[0] ?? 'Demo'}`,
          relationship: 'hijo/a',
          allocationPercent: '50.00',
          identityNumber: `179100${member.memberCode.replace(/\D/g, '').padStart(4, '0')}`,
        },
      ]

      for (const beneficiary of beneficiaries) {
        await api('POST', '/insurance/beneficiaries', adminToken, {
          memberId: member.id,
          givenNames: beneficiary.givenNames,
          familyNames: beneficiary.familyNames,
          relationship: beneficiary.relationship,
          allocationPercent: beneficiary.allocationPercent,
          identityType: 'cedula',
          identityNumber: beneficiary.identityNumber,
          birthDate: '2010-01-15',
        })
      }
    }

    const insuranceMembers = [maria, jorge, patricia, baseMember].filter(
      (member): member is DemoMember => Boolean(member),
    )
    const insurancePolicyByMember = new Map<string, Json>()
    for (const member of insuranceMembers) {
      const policy = await ensureInsurancePolicy(member)
      insurancePolicyByMember.set(member.id, policy)
      await ensureBeneficiaries(member)
    }
    log(`Pólizas de seguro vigentes: ${insuranceMembers.length}`)

    const mariaPolicy = insurancePolicyByMember.get(maria.id)
    if (!mariaPolicy) throw new Error('No se pudo emitir la póliza demo de María')

    const claimsResult = await api(
      'GET',
      `/insurance/claims?memberId=${maria.id}&limit=100`,
      adminToken,
    )
    const existingClaim = (claimsResult.data as Json[]).find((claim) =>
      String(claim.reason ?? '').includes('[Demo]'),
    )
    if (!existingClaim) {
      await api('POST', '/insurance/claims', adminToken, {
        memberId: maria.id,
        coverageId: mariaPolicy.id,
        claimType: 'death',
        occurredOn: addDaysIso(today, -5),
        reportedOn: today,
        requestedAmount: '2500.00',
        reason: '[Demo] Reclamo pendiente de revisión del comité de seguro',
        documentIds: [],
      })
      log('Reclamo de seguro pendiente de revisión')
    }

    // Gobernanza: reglas de multas, reunión cerrada y reunión próxima.
    await api('PUT', '/governance/fine-rules', adminToken, {
      enabled: true,
      fineAmount: '5.00',
      mandatoryMeetingTypes: ['assembly'],
      justificationDays: 3,
      requiresApproval: true,
      reason: '[Demo] Reglas de multa para el escenario de prueba',
    })
    log('Reglas de multas habilitadas')

    const activeDemoMembers = [...demoMembers.values()].filter(
      (member) => member.status === 'active',
    )
    const inviteeIds = [...activeDemoMembers.map((member) => member.id), socioMemberId]

    async function ensureMeeting(
      title: string,
      startsAt: string,
      confirmationDeadline?: string,
    ): Promise<Json> {
      const search = await api(
        'GET',
        `/governance/meetings?search=${encodeURIComponent(title)}&limit=100`,
        adminToken,
      )
      let meeting = (search.data as Json[]).find((item) => item.title === title)

      if (!meeting) {
        const created = await api('POST', '/governance/meetings', adminToken, {
          title,
          type: 'assembly',
          startsAt,
          mode: 'in_person',
          location: 'Casa comunal · Quito',
          description: '[Demo] Reunión del escenario de demostración',
          agenda: ['Apertura', 'Revisión de aportaciones', 'Decisiones del comité'],
          confirmationDeadline: confirmationDeadline ?? null,
          inviteeIds,
          documentIds: [],
        })
        meeting = created.data
        log(`Reunión creada: ${title}`)
      }

      if (meeting.status === 'draft') {
        const published = await api(
          'POST',
          `/governance/meetings/${meeting.id}/publish`,
          adminToken,
        )
        meeting = published.data
        log(`Reunión publicada: ${title}`)
      }

      return meeting
    }

    const closedMeeting = await ensureMeeting(
      '[Demo] Asamblea cerrada',
      isoDateTime(addDaysIso(today, -10)),
    )

    if (closedMeeting.status === 'published') {
      const absentMember = demoMembers.get('jorge')!
      const attendance = activeDemoMembers.map((member) => ({
        memberId: member.id,
        status: member.id === absentMember.id ? 'absent' : 'present',
        note: member.id === absentMember.id ? '[Demo] Ausencia para generar multa' : undefined,
      }))
      await api(
        'PUT',
        `/governance/meetings/${closedMeeting.id}/attendance`,
        adminToken,
        { records: attendance },
      )
      await api('POST', `/governance/meetings/${closedMeeting.id}/close`, adminToken, {
        minutes:
          '[Demo] Se revisaron aportaciones, cartera y seguro. Se aprobó el plan de trabajo y se registró la asistencia.',
        agreements: [
          {
            title: '[Demo] Revisar cartera vencida',
            detail: 'La tesorería dará seguimiento a las cuotas vencidas.',
            status: 'pending',
          },
        ],
        minutesPublic: true,
        generateFines: true,
      })
      log('Reunión cerrada con asistencia y multa generada')
    }

    const finesResult = await api(
      'GET',
      `/fines?meetingId=${closedMeeting.id}&limit=100`,
      adminToken,
    )
    if ((finesResult.data as Json[]).length === 0) {
      await api(
        'POST',
        `/governance/meetings/${closedMeeting.id}/fines/generate`,
        adminToken,
        { reason: '[Demo] Multa por ausencia', includeLate: false },
      )
      log('Multa pendiente generada')
    }

    const upcomingMeeting = await ensureMeeting(
      '[Demo] Asamblea próxima',
      isoDateTime(addDaysIso(today, 7)),
      isoDateTime(addDaysIso(today, 5)),
    )
    log(`Reunión próxima: ${upcomingMeeting.title}`)

    // El socio del portal debe ver también las reuniones demo ya publicadas
    // (las creadas en ejecuciones anteriores del seed).
    await AppDataSource.query(
      `INSERT INTO governance.meeting_invitees (meeting_id, member_id, invited_at)
       SELECT meeting.id, $1, now()
         FROM governance.meetings meeting
        WHERE meeting.association_id = $2
          AND meeting.title LIKE '[Demo]%'
       ON CONFLICT DO NOTHING`,
      [socioMemberId, associationId],
    )

    const carlosMember = demoMembers.get('carlos')!
    const justificationsResult = await api(
      'GET',
      `/governance/justifications?meetingId=${upcomingMeeting.id}&memberId=${carlosMember.id}&limit=100`,
      adminToken,
    )
    if ((justificationsResult.data as Json[]).length === 0) {
      await api('POST', '/governance/justifications', adminToken, {
        meetingId: upcomingMeeting.id,
        memberId: carlosMember.id,
        explanation:
          '[Demo] Solicito justificación por viaje de trabajo. Adjuntaré el comprobante correspondiente.',
      })
      log('Justificación pendiente de aprobación')
    }

    // Notificaciones no leídas para los usuarios de prueba.
    const notificationRepository = AppDataSource.getRepository(MemberNotification)
    const notificationSeeds = [
      {
        kind: 'contributions',
        title: '[Demo] Aportaciones del período',
        message: 'Hay aportaciones registradas y otras pendientes de cobro en el período actual.',
      },
      {
        kind: 'credit',
        title: '[Demo] Crédito por revisar',
        message: 'Existe una solicitud lista para decisión y un préstamo con cuotas vencidas.',
      },
      {
        kind: 'governance',
        title: '[Demo] Reunión programada',
        message: 'La próxima asamblea está publicada y tiene una justificación pendiente.',
      },
    ]

    let notificationsCreated = 0
    for (const user of BASE_USERS) {
      const memberId = baseMemberByEmail.get(user.email)
      if (!memberId) continue
      for (const notification of notificationSeeds) {
        const existing = await notificationRepository.findOne({
          where: { memberId, title: notification.title },
        })
        if (existing) continue
        await notificationRepository.save(
          notificationRepository.create({
            memberId,
            kind: notification.kind,
            title: notification.title,
            message: notification.message,
            relatedEntityType: null,
            relatedEntityId: null,
            readAt: null,
          }),
        )
        notificationsCreated += 1
      }
    }
    const unreadDemoNotifications = await notificationRepository
      .createQueryBuilder('notification')
      .where("notification.title LIKE '[Demo]%'")
      .andWhere('notification.read_at IS NULL')
      .getCount()
    log(`Notificaciones no leídas: ${unreadDemoNotifications} (${notificationsCreated} nuevas)`)

    // Verificación contable rápida.
    const ledger = await api('GET', '/ledger/entries?limit=1', adminToken)
    const debits = Number(ledger.summary?.debits ?? 0)
    const credits = Number(ledger.summary?.credits ?? 0)
    if (Math.abs(debits - credits) > 0.001) {
      throw new Error(`Libro mayor desbalanceado: débitos=${debits} créditos=${credits}`)
    }

    const funds = await api('GET', '/funds', adminToken)
    const negativeFund = (funds.data as Json[]).find((fund) => Number(fund.cashBalance) < 0)
    if (negativeFund) {
      throw new Error(`Fondo con caja negativa: ${negativeFund.code}`)
    }

    const summary = {
      membersActive: activeDemoMembers.length + 3,
      membersInactive: 1,
      contributions: previousPeriods.length * 3 + 4 + 6,
      policies: 2,
      loans: 3,
      pendingApplication: pendingApplication.applicationCode,
      insurancePolicies: insuranceMembers.length,
      beneficiaries: insuranceMembers.length * 2,
      claims: 1,
      meetings: 2,
      fines: (finesResult.data as Json[]).length || 1,
      justifications: 1,
      notifications: unreadDemoNotifications,
      ledgerDebits: money(debits),
      ledgerCredits: money(credits),
    }

    const auditRepository = AppDataSource.getRepository(AuditEvent)
    const existingMarker = await auditRepository.findOne({
      where: { associationId, eventType: 'demo.seed.completed' },
    })
    if (!existingMarker) {
      await auditService.record({
        associationId,
        actorUserId: adminUserId,
        actorRoles: ['admin'],
        eventType: 'demo.seed.completed',
        entitySchema: 'demo',
        entityTable: 'seed',
        entityId: null,
        after: summary,
        reason: '[Demo] Escenario de demostración cargado',
        requestId: randomUUID(),
        ipAddress: null,
        userAgent: 'seed:demo',
      })
    }

    const users = BASE_USERS.map((user) => ({
      email: user.email,
      password: user.password,
      role: user.role,
      label: user.label,
    }))

    console.log('\n=== Usuarios disponibles ===')
    console.table(users)
    console.log('\n=== Resumen del escenario demo ===')
    console.table([summary])
    console.log('\nSeed de demostración completado correctamente.')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await AppDataSource.destroy()
  }
}

main().catch((error) => {
  console.error('\nSeed de demostración falló:')
  console.error(error)
  process.exit(1)
})
