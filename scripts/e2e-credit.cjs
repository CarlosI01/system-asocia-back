require('dotenv').config()
const { Client } = require('pg')

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:4321/api/v1'
const START = new Date().toISOString()

const MEMBER_A = '0f9b9523-de9c-4c4c-bcfc-ed13afdb29bc' // AS-002, socio
const MEMBER_B = '7b8958fc-d90e-46dc-b1b4-eb7d0ae3d4fa' // AS-003, tesorero

const client = new Client({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
})

const checks = []
let failures = 0

function check(name, condition, details) {
  const ok = Boolean(condition)
  checks.push({ name, ok, details })
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}\t${name}${details === undefined ? '' : `\t${JSON.stringify(details)}`}`)
  return ok
}

async function api(method, path, options = {}) {
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}) }
  if (options.token) headers.Authorization = `Bearer ${options.token}`
  if (options.headers) Object.assign(headers, options.headers)

  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  })

  const text = await response.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = text
  }

  return { status: response.status, body, text }
}

async function login(email, password) {
  const response = await api('POST', '/auth/login', { body: { email, password } })
  check(`login ${email}`, response.status === 200 && Boolean(response.body?.accessToken), response.status)
  return response.body?.accessToken
}

async function count(table) {
  const rows = await client.query(`SELECT count(*)::int AS n FROM ${table}`)
  return rows.rows[0].n
}

async function counts() {
  const tables = [
    'credit.credit_products',
    'credit.credit_policy_versions',
    'credit.loan_applications',
    'credit.application_status_events',
    'credit.application_decisions',
    'credit.application_recommendations',
    'credit.eligibility_evaluations',
    'credit.loans',
    'credit.loan_installments',
    'credit.interest_accruals',
    'finance.disbursements',
    'finance.payment_receipts',
    'finance.payment_allocations',
    'finance.journal_entries',
    'finance.journal_lines',
    'finance.ledger_accounts',
    'savings.member_savings_accounts',
    'savings.contribution_dues',
    'savings.savings_entries',
    'audit.idempotency_requests',
    'audit.audit_events',
    'auth.sessions',
    'auth.login_attempts',
  ]

  const result = {}
  for (const table of tables) {
    result[table] = await count(table)
  }
  return result
}

async function cleanup() {
  const deletes = [
    'DELETE FROM savings.savings_entries',
    'DELETE FROM finance.payment_allocations',
    'DELETE FROM credit.interest_accruals',
    'DELETE FROM credit.loan_restructures',
    'DELETE FROM credit.loan_installments',
    'DELETE FROM finance.journal_lines',
    'DELETE FROM credit.loans',
    'DELETE FROM finance.disbursements',
    'DELETE FROM finance.payment_receipts',
    'DELETE FROM finance.journal_entries',
    'DELETE FROM credit.application_documents',
    'DELETE FROM credit.application_guarantors',
    'DELETE FROM credit.application_document_requests',
    'DELETE FROM credit.application_recommendations',
    'DELETE FROM credit.application_decisions',
    'DELETE FROM credit.eligibility_evaluations',
    'DELETE FROM credit.application_status_events',
    'DELETE FROM credit.loan_applications',
    'DELETE FROM credit.credit_policy_versions',
    'DELETE FROM credit.credit_products',
    'DELETE FROM savings.contribution_dues',
    'DELETE FROM savings.member_savings_accounts',
    'DELETE FROM savings.contribution_miss_events',
    "DELETE FROM finance.ledger_accounts WHERE code IN ('LOAN-RECEIVABLE', 'LOAN-INT-RECV')",
    'DELETE FROM audit.idempotency_requests',
    'DELETE FROM audit.audit_events WHERE occurred_at >= $1',
    'DELETE FROM auth.sessions WHERE created_at >= $1',
    'DELETE FROM auth.login_attempts WHERE attempted_at >= $1',
  ]

  await client.query('BEGIN')
  for (const statement of deletes) {
    await client.query(statement, statement.includes('$1') ? [START] : [])
  }
  await client.query('COMMIT')
}

async function main() {
  await client.connect()
  const baseline = await counts()
  console.log('BASELINE', baseline)

  const admin = await login('admin@asocia.local', 'Admin1234')
  const socio = await login('socio@asocia.demo.ec', 'Asocia2026')
  const treasurer = await login('tesorero@asocia.local', 'Asocia2026')

  // --------------------------- Políticas ---------------------------
  const policiesBefore = await api('GET', '/credit/policies', { token: admin })
  check('GET /credit/policies antes', policiesBefore.status === 200 && policiesBefore.body.data.length === 0, policiesBefore.status)

  const settings = await api('GET', '/credit/settings', { token: admin })
  check(
    'GET /credit/settings',
    settings.status === 200 && settings.body.data.contributionPlan?.amount === '25.00',
    settings.body?.data,
  )

  const noPolicyBody = {
    code: 'TEST-NO-ELIGIBLE',
    name: 'Prueba sin antigüedad',
    description: 'Política de prueba para validar antigüedad mínima.',
    effectiveFrom: '2026-01-01',
    minMembershipMonths: 6,
    minContributionMonths: 0,
    maxPendingContributionPeriods: 0,
    maxMissedContributionPeriods: 2,
    maxActiveLoans: 1,
    minAmount: '10.00',
    maxAmount: '1000.00',
    minTermMonths: 12,
    maxTermMonths: 12,
    interestRatePercent: '12.000000',
    amortizationMethod: 'french',
    paymentFrequencyMonths: 1,
    limitBySavings: false,
    limitByPaymentCapacity: false,
    limitByHistory: false,
  }

  const noPolicyRes = await api('POST', '/credit/policies', { token: admin, body: noPolicyBody })
  check('POST /credit/policies (no elegible) 201', noPolicyRes.status === 201, noPolicyRes.body)
  const noPolicyId = noPolicyRes.body?.data?.policy?.id

  const yesPolicyBody = {
    code: 'TEST-ELIGIBLE',
    name: 'Prueba elegible por ahorro',
    description: 'Política de prueba con límite por aportaciones.',
    effectiveFrom: '2026-01-01',
    minMembershipMonths: 0,
    minContributionMonths: 1,
    maxPendingContributionPeriods: 0,
    maxMissedContributionPeriods: 2,
    maxActiveLoans: 1,
    minAmount: '10.00',
    maxAmount: '1000.00',
    minTermMonths: 12,
    maxTermMonths: 12,
    interestRatePercent: '12.000000',
    amortizationMethod: 'french',
    paymentFrequencyMonths: 1,
    limitBySavings: true,
    savingsMultiplier: '8.000000',
    limitByPaymentCapacity: false,
    limitByHistory: false,
  }

  const yesPolicyRes = await api('POST', '/credit/policies', { token: admin, body: yesPolicyBody })
  check('POST /credit/policies (elegible) 201', yesPolicyRes.status === 201, yesPolicyRes.body)
  const yesPolicyId = yesPolicyRes.body?.data?.policy?.id
  const yesProductId = yesPolicyRes.body?.data?.productId

  const policiesAfter = await api('GET', '/credit/policies', { token: admin })
  check(
    'GET /credit/policies devuelve 2 productos',
    policiesAfter.status === 200 &&
      policiesAfter.body.data.length === 2 &&
      policiesAfter.body.data.every((item) => item.policy?.id),
    policiesAfter.body?.data?.length,
  )

  const socioPolicyForbidden = await api('POST', '/credit/policies', { token: socio, body: noPolicyBody })
  check('control acceso: socio no crea políticas → 403', socioPolicyForbidden.status === 403, socioPolicyForbidden.status)

  // ------------------------- Elegibilidad --------------------------
  const evalNo = await api('POST', '/credit/eligibility/evaluate', {
    token: admin,
    body: { memberId: MEMBER_A, policyId: noPolicyId, termMonths: 12 },
  })
  check(
    'elegibilidad no apto por antigüedad',
    evalNo.status === 200 &&
      evalNo.body.data.eligible === false &&
      evalNo.body.data.reasons.some((r) => r.code === 'MEMBERSHIP_BELOW_MINIMUM'),
    evalNo.body?.data?.reasons,
  )

  const evalBeforeContribution = await api('POST', '/credit/eligibility/evaluate', {
    token: admin,
    body: { memberId: MEMBER_A, policyId: yesPolicyId, termMonths: 12 },
  })
  check(
    'elegibilidad no apto sin aportaciones',
    evalBeforeContribution.status === 200 &&
      evalBeforeContribution.body.data.eligible === false &&
      evalBeforeContribution.body.data.reasons.some((r) => r.code === 'CONTRIBUTION_PERIODS_BELOW_MINIMUM') &&
      evalBeforeContribution.body.data.reasons.some((r) => r.code === 'NO_SAVINGS_BALANCE'),
    evalBeforeContribution.body?.data?.reasons,
  )

  const socioOtherEligibility = await api('POST', '/credit/eligibility/evaluate', {
    token: socio,
    body: { memberId: MEMBER_B, policyId: yesPolicyId, termMonths: 12 },
  })
  check('control acceso: socio evalúa a otro socio → 403', socioOtherEligibility.status === 403, socioOtherEligibility.status)

  // Aportaciones de prueba para respaldar el crédito.
  const contributionA = await api('POST', '/savings/contributions', {
    token: admin,
    body: { memberId: MEMBER_A, period: '2026-11', amount: '25.00', method: 'cash', note: 'Aporte base E2E crédito' },
  })
  check('aportación AS-002 registrada', contributionA.status === 201, contributionA.body)

  const contributionB = await api('POST', '/savings/contributions', {
    token: admin,
    body: { memberId: MEMBER_B, period: '2026-11', amount: '25.00', method: 'cash', note: 'Aporte base E2E crédito' },
  })
  check('aportación AS-003 registrada', contributionB.status === 201, contributionB.body)

  const evalAfterContribution = await api('POST', '/credit/eligibility/evaluate', {
    token: admin,
    body: { memberId: MEMBER_A, policyId: yesPolicyId, termMonths: 12, amount: '100.00' },
  })
  check(
    'elegibilidad apto con aportaciones',
    evalAfterContribution.status === 200 &&
      evalAfterContribution.body.data.eligible === true &&
      evalAfterContribution.body.data.limits.finalMaximum === '200.00',
    evalAfterContribution.body?.data?.limits,
  )

  const evalExceeds = await api('POST', '/credit/eligibility/evaluate', {
    token: admin,
    body: { memberId: MEMBER_A, policyId: yesPolicyId, termMonths: 12, amount: '500.00' },
  })
  check(
    'elegibilidad detecta monto sobre el límite',
    evalExceeds.status === 200 &&
      evalExceeds.body.data.reasons.some((r) => r.code === 'AMOUNT_EXCEEDS_ELIGIBLE_LIMIT'),
    evalExceeds.body?.data?.reasons,
  )

  // --------------------- Fondo de crédito --------------------------
  const deposit = await api('POST', '/treasury/movements', {
    token: admin,
    body: {
      fund: 'loan',
      type: 'deposit',
      amount: '1000.00',
      description: 'Aporte de prueba al fondo de crédito',
      method: 'cash',
    },
  })
  check('depósito al fondo de crédito', deposit.status === 201, deposit.body)

  const fundsBefore = await api('GET', '/funds', { token: admin })
  const loanFundBefore = fundsBefore.body?.data?.find((fund) => fund.code === 'loan')
  check('caja del fondo de crédito = 1000.00', loanFundBefore?.cashBalance === '1000.00', loanFundBefore?.cashBalance)

  // --------------------- Solicitud AS-002 --------------------------
  const appARes = await api('POST', '/credit/applications', {
    token: admin,
    body: {
      memberId: MEMBER_A,
      policyId: yesPolicyId,
      amount: '100.00',
      termMonths: 12,
      purpose: 'Capital de trabajo para prueba E2E',
      observations: 'Solicitud generada por la prueba de integración.',
    },
  })
  check('POST /credit/applications AS-002 201', appARes.status === 201, appARes.body)
  const appAId = appARes.body?.data?.id
  check('solicitud AS-002 en borrador', appARes.body?.data?.status === 'draft', appARes.body?.data?.status)

  const appAUpdate = await api('PATCH', `/credit/applications/${appAId}`, {
    token: admin,
    body: {
      version: 1,
      purpose: 'Capital de trabajo para prueba E2E (actualizada)',
      monthlyIncome: '500.00',
      monthlyExpenses: '200.00',
      monthlyDebts: '0.00',
    },
  })
  check('PATCH solicitud borrador 200', appAUpdate.status === 200, appAUpdate.body)
  check('versión de solicitud incrementada', appAUpdate.body?.data?.version === 2, appAUpdate.body?.data?.version)

  const appASubmit = await api('POST', `/credit/applications/${appAId}/submit`, { token: admin })
  check('POST submit 200', appASubmit.status === 200 && appASubmit.body.data.status === 'submitted', appASubmit.body?.data?.status)

  const appAEvaluate = await api('POST', `/credit/applications/${appAId}/evaluate`, {
    token: admin,
    body: { note: 'Evaluación de prueba' },
  })
  check(
    'POST evaluate 200',
    appAEvaluate.status === 200 && appAEvaluate.body.data.status === 'evaluating',
    appAEvaluate.body?.data?.status,
  )

  const appARecommend = await api('POST', `/credit/applications/${appAId}/recommendation`, {
    token: admin,
    body: { recommendation: 'favorable', note: 'Recomendación favorable de prueba', recommendedAmount: '100.00' },
  })
  check(
    'POST recommendation 200',
    appARecommend.status === 200 && appARecommend.body.data.status === 'recommended',
    appARecommend.body?.data?.status,
  )

  const appADecision = await api('POST', `/credit/applications/${appAId}/decision`, {
    token: admin,
    body: { decision: 'approve', note: 'Aprobación de prueba', amountApproved: '100.00' },
  })
  check(
    'POST decision approve 200',
    appADecision.status === 200 && appADecision.body.data.status === 'approved',
    appADecision.body?.data?.status,
  )

  const disbA = await api('POST', `/credit/applications/${appAId}/disburse`, {
    token: treasurer,
    headers: { 'Idempotency-Key': 'e2e-disb-a-1' },
    body: { disbursementDate: '2026-09-01', method: 'cash', idempotencyKey: 'e2e-disb-a-1' },
  })
  check('POST disburse AS-002 201', disbA.status === 201, disbA.body)
  const loanAId = disbA.body?.data?.id
  check(
    'desembolso genera préstamo activo y 100.00',
    disbA.body?.data?.status === 'active' && disbA.body?.data?.principalOutstanding === '100.00',
    { status: disbA.body?.data?.status, principal: disbA.body?.data?.principalOutstanding },
  )

  const disbAReplay = await api('POST', `/credit/applications/${appAId}/disburse`, {
    token: treasurer,
    headers: { 'Idempotency-Key': 'e2e-disb-a-1' },
    body: { disbursementDate: '2026-09-01', method: 'cash', idempotencyKey: 'e2e-disb-a-1' },
  })
  check(
    'desembolso idempotente 200 mismo préstamo',
    disbAReplay.status === 200 && disbAReplay.body.data.id === loanAId,
    disbAReplay.status,
  )

  const scheduleA = await api('GET', `/loans/${loanAId}/schedule`, { token: admin })
  const scheduleSum = scheduleA.body?.data?.data?.reduce(
    (sum, row) => sum + Math.round(Number(row.plannedPrincipal) * 100),
    0,
  )
  check(
    'cronograma 12 cuotas suma 100.00',
    scheduleA.status === 200 && scheduleA.body.data.data.length === 12 && scheduleSum === 10000,
    { rows: scheduleA.body?.data?.data?.length, scheduleSum },
  )

  const fundsAfterDisb = await api('GET', '/funds', { token: admin })
  const loanFundAfterDisb = fundsAfterDisb.body?.data?.find((fund) => fund.code === 'loan')
  check('caja del fondo tras desembolso = 900.00', loanFundAfterDisb?.cashBalance === '900.00', loanFundAfterDisb?.cashBalance)

  // ---------------------- Devengos y pago -------------------------
  const accrualRes = await api('POST', `/loans/${loanAId}/accruals/simulate`, {
    token: treasurer,
    body: { cutoffDate: '2026-11-22' },
  })
  check(
    'devengo de interés genera 2 cuotas vencidas',
    accrualRes.status === 200 && accrualRes.body.data.created === 2 && accrualRes.body.data.accruedAmount === '1.92',
    { created: accrualRes.body?.data?.created, accrued: accrualRes.body?.data?.accruedAmount },
  )

  const accrualsList = await api('GET', `/loans/${loanAId}/accruals`, { token: admin })
  check(
    'GET devengos devuelve 2 registros con asiento',
    accrualsList.status === 200 &&
      accrualsList.body.data.data.length === 2 &&
      accrualsList.body.data.data.every((item) => item.postedEntry?.id),
    accrualsList.body?.data?.data?.length,
  )

  const loanBeforePayment = await api('GET', `/loans/${loanAId}`, { token: admin })
  check(
    'interés pendiente antes del pago = 1.92',
    loanBeforePayment.body?.data?.interestOutstanding === '1.92',
    loanBeforePayment.body?.data?.interestOutstanding,
  )

  const paymentRes = await api('POST', `/loans/${loanAId}/payments`, {
    token: treasurer,
    headers: { 'Idempotency-Key': 'e2e-pay-a-1' },
    body: {
      amount: '10.00',
      method: 'cash',
      paidAt: '2026-11-22',
      note: 'Pago de cuota de prueba',
      idempotencyKey: 'e2e-pay-a-1',
    },
  })
  check('POST payment 201', paymentRes.status === 201, paymentRes.body)
  const receiptAId = paymentRes.body?.data?.id

  const allocations = paymentRes.body?.data?.allocations ?? []
  const interestApplied = allocations.reduce((sum, row) => sum + Math.round(Number(row.interest) * 100), 0)
  const principalApplied = allocations.reduce((sum, row) => sum + Math.round(Number(row.principal) * 100), 0)
  check(
    'pago imputa interés 1.92 y capital 8.08',
    paymentRes.body?.data?.amount === '10.00' && interestApplied === 192 && principalApplied === 808,
    { interestApplied, principalApplied, allocations: allocations.length },
  )

  const paymentReplay = await api('POST', `/loans/${loanAId}/payments`, {
    token: treasurer,
    headers: { 'Idempotency-Key': 'e2e-pay-a-1' },
    body: {
      amount: '10.00',
      method: 'cash',
      paidAt: '2026-11-22',
      note: 'Pago de cuota de prueba',
      idempotencyKey: 'e2e-pay-a-1',
    },
  })
  check(
    'pago idempotente 200 mismo comprobante',
    paymentReplay.status === 200 && paymentReplay.body.data.id === receiptAId,
    paymentReplay.status,
  )

  const receiptGet = await api('GET', `/credit/receipts/${receiptAId}`, { token: admin })
  check('GET comprobante de pago 200', receiptGet.status === 200 && receiptGet.body.data.amount === '10.00', receiptGet.status)

  const loanAfterPayment = await api('GET', `/loans/${loanAId}`, { token: admin })
  check(
    'saldo tras pago: capital 91.92 e interés 0',
    loanAfterPayment.body?.data?.principalOutstanding === '91.92' &&
      loanAfterPayment.body?.data?.interestOutstanding === '0.00',
    {
      principal: loanAfterPayment.body?.data?.principalOutstanding,
      interest: loanAfterPayment.body?.data?.interestOutstanding,
    },
  )

  const fundsAfterPayment = await api('GET', '/funds', { token: admin })
  const loanFundAfterPayment = fundsAfterPayment.body?.data?.find((fund) => fund.code === 'loan')
  check('caja tras pago = 910.00', loanFundAfterPayment?.cashBalance === '910.00', loanFundAfterPayment?.cashBalance)

  // --------------------- Solicitud AS-003 -------------------------
  const appBRes = await api('POST', '/credit/applications', {
    token: admin,
    body: {
      memberId: MEMBER_B,
      policyId: yesPolicyId,
      amount: '50.00',
      termMonths: 12,
      purpose: 'Préstamo de prueba para control de acceso',
      submit: true,
    },
  })
  check('POST /credit/applications AS-003 201', appBRes.status === 201 && appBRes.body.data.status === 'submitted', appBRes.body)
  const appBId = appBRes.body?.data?.id

  const appBEvaluate = await api('POST', `/credit/applications/${appBId}/evaluate`, { token: admin, body: { note: 'Evaluación AS-003' } })
  check('evaluación AS-003', appBEvaluate.status === 200, appBEvaluate.body)

  const appBRecommend = await api('POST', `/credit/applications/${appBId}/recommendation`, {
    token: admin,
    body: { recommendation: 'favorable', note: 'Recomendación AS-003', recommendedAmount: '50.00' },
  })
  check('recomendación AS-003', appBRecommend.status === 200, appBRecommend.body)

  const appBDecision = await api('POST', `/credit/applications/${appBId}/decision`, {
    token: admin,
    body: { decision: 'approve', note: 'Aprobación AS-003', amountApproved: '50.00' },
  })
  check('aprobación AS-003', appBDecision.status === 200, appBDecision.body)

  const disbB = await api('POST', `/credit/applications/${appBId}/disburse`, {
    token: treasurer,
    headers: { 'Idempotency-Key': 'e2e-disb-b-1' },
    body: { disbursementDate: '2026-11-22', method: 'cash', idempotencyKey: 'e2e-disb-b-1' },
  })
  check('desembolso AS-003 201', disbB.status === 201, disbB.body)
  const loanBId = disbB.body?.data?.id

  const fundsFinal = await api('GET', '/funds', { token: admin })
  const loanFundFinal = fundsFinal.body?.data?.find((fund) => fund.code === 'loan')
  check('caja final del fondo = 860.00', loanFundFinal?.cashBalance === '860.00', loanFundFinal?.cashBalance)

  // ----------------------- Control de acceso -----------------------
  const socioLoans = await api('GET', '/loans', { token: socio })
  check(
    'socio lista solo sus préstamos',
    socioLoans.status === 200 &&
      socioLoans.body.meta.total === 1 &&
      socioLoans.body.data.every((loan) => loan.member.memberCode === 'AS-002'),
    { total: socioLoans.body?.meta?.total, codes: socioLoans.body?.data?.map((loan) => loan.member.memberCode) },
  )

  const socioOwnLoan = await api('GET', `/loans/${loanAId}`, { token: socio })
  check('socio consulta su préstamo → 200', socioOwnLoan.status === 200, socioOwnLoan.status)

  const socioOtherLoan = await api('GET', `/loans/${loanBId}`, { token: socio })
  check('socio consulta préstamo ajeno → 403', socioOtherLoan.status === 403 && socioOtherLoan.body?.code === 'FORBIDDEN', socioOtherLoan.status)

  const socioOtherApp = await api('GET', `/credit/applications/${appBId}`, { token: socio })
  check('socio consulta solicitud ajena → 403', socioOtherApp.status === 403, socioOtherApp.status)

  const socioOtherReceipt = await api('GET', `/credit/receipts/${receiptAId}`, { token: socio })
  check('socio consulta su comprobante → 200', socioOtherReceipt.status === 200, socioOtherReceipt.status)

  const socioPayment = await api('POST', `/loans/${loanAId}/payments`, {
    token: socio,
    body: { amount: '1.00', method: 'cash' },
  })
  check('socio no registra pagos → 403', socioPayment.status === 403, socioPayment.status)

  const treasurerLoans = await api('GET', '/loans', { token: treasurer })
  check('tesorero lista todos los préstamos', treasurerLoans.status === 200 && treasurerLoans.body.meta.total === 2, treasurerLoans.body?.meta?.total)

  const treasurerOtherLoan = await api('GET', `/loans/${loanBId}`, { token: treasurer })
  check('tesorero consulta préstamo ajeno → 200', treasurerOtherLoan.status === 200, treasurerOtherLoan.status)

  // ------------------- Verificación contable -----------------------
  const journalRows = await client.query(`
    SELECT entry.id, entry.entry_number, entry.source_type, entry.booked_on,
           COALESCE(SUM(line.debit), 0)::text AS debits,
           COALESCE(SUM(line.credit), 0)::text AS credits
      FROM finance.journal_entries entry
      INNER JOIN finance.journal_lines line ON line.journal_entry_id = entry.id
     WHERE entry.source_type IN ('loan_disbursement', 'loan_payment', 'interest_accrual')
     GROUP BY entry.id, entry.entry_number, entry.source_type, entry.booked_on
     ORDER BY entry.created_at`)

  const balanced = journalRows.rows.every((row) => Number(row.debits) === Number(row.credits))
  const disbursementEntries = journalRows.rows.filter((row) => row.source_type === 'loan_disbursement')
  const paymentEntries = journalRows.rows.filter((row) => row.source_type === 'loan_payment')
  const accrualEntries = journalRows.rows.filter((row) => row.source_type === 'interest_accrual')

  check(
    'libro mayor cuadrado (débitos = créditos)',
    journalRows.rows.length > 0 && balanced,
    { entries: journalRows.rows.length, disbursementEntries: disbursementEntries.length, paymentEntries: paymentEntries.length, accrualEntries: accrualEntries.length },
  )

  check(
    'asientos de desembolso, pago y devengo presentes',
    disbursementEntries.length === 2 && paymentEntries.length === 1 && accrualEntries.length === 2,
    { disbursementEntries: disbursementEntries.length, paymentEntries: paymentEntries.length, accrualEntries: accrualEntries.length },
  )

  const paymentLines = await client.query(`
    SELECT account.code, line.debit::text AS debit, line.credit::text AS credit
      FROM finance.journal_lines line
      INNER JOIN finance.journal_entries entry ON entry.id = line.journal_entry_id
      INNER JOIN finance.ledger_accounts account ON account.id = line.account_id
     WHERE entry.source_type = 'loan_payment'
     ORDER BY account.code`)

  const cashLine = paymentLines.rows.find((row) => row.code === 'LOAN-CASH')
  const interestRecvLine = paymentLines.rows.find((row) => row.code === 'LOAN-INT-RECV')
  const receivableLine = paymentLines.rows.find((row) => row.code === 'LOAN-RECEIVABLE')
  check(
    'asiento de pago: caja 10 / interés 1.92 / cartera 8.08',
    cashLine?.debit === '10.00' &&
      interestRecvLine?.credit === '1.92' &&
      receivableLine?.credit === '8.08',
    { cashLine, interestRecvLine, receivableLine },
  )

  const accountBalances = await client.query(`
    SELECT account.code,
           COALESCE(SUM(line.debit - line.credit), 0)::text AS balance
      FROM finance.ledger_accounts account
      LEFT JOIN finance.journal_lines line ON line.account_id = account.id
     WHERE account.code IN ('LOAN-CASH', 'LOAN-RECEIVABLE', 'LOAN-INT-RECV', 'LOAN-INCOME')
     GROUP BY account.code
     ORDER BY account.code`)
  check(
    'saldos contables coherentes',
    accountBalances.rows.find((row) => row.code === 'LOAN-CASH')?.balance === '860.00' &&
      accountBalances.rows.find((row) => row.code === 'LOAN-RECEIVABLE')?.balance === '141.92' &&
      accountBalances.rows.find((row) => row.code === 'LOAN-INT-RECV')?.balance === '0.00' &&
      accountBalances.rows.find((row) => row.code === 'LOAN-INCOME')?.balance === '-1001.92',
    accountBalances.rows,
  )

  // ----------------------------- Auditoría -------------------------
  const auditRows = await client.query(`
    SELECT event_type, count(*)::int AS n
      FROM audit.audit_events
     WHERE occurred_at >= $1
     GROUP BY event_type
     ORDER BY event_type`, [START])
  const auditMap = Object.fromEntries(auditRows.rows.map((row) => [row.event_type, row.n]))
  const requiredAudit = [
    'credit.policy_created',
    'credit.eligibility_evaluated',
    'credit.application_created',
    'credit.application_updated',
    'credit.application_submitted',
    'credit.application_evaluated',
    'credit.recommendation_recorded',
    'credit.decision_recorded',
    'credit.loan_disbursed',
    'credit.interest_accrued',
    'credit.loan_payment_recorded',
    'savings.contribution_recorded',
    'treasury.movement_recorded',
  ]
  check(
    'auditoría de todas las operaciones',
    requiredAudit.every((eventType) => (auditMap[eventType] ?? 0) >= 1),
    auditMap,
  )

  return { baseline, auditMap }
}

main()
  .then(async (summary) => {
    await cleanup()
    const finalCounts = await counts()

    const expectedZero = [
      'credit.credit_products',
      'credit.credit_policy_versions',
      'credit.loan_applications',
      'credit.application_status_events',
      'credit.application_decisions',
      'credit.application_recommendations',
      'credit.eligibility_evaluations',
      'credit.loans',
      'credit.loan_installments',
      'credit.interest_accruals',
      'finance.disbursements',
      'finance.payment_receipts',
      'finance.payment_allocations',
      'finance.journal_entries',
      'finance.journal_lines',
      'savings.member_savings_accounts',
      'savings.contribution_dues',
      'savings.savings_entries',
      'audit.idempotency_requests',
    ]

    check(
      'restauración: tablas transaccionales en cero',
      expectedZero.every((table) => finalCounts[table] === 0),
      expectedZero.reduce((acc, table) => ({ ...acc, [table]: finalCounts[table] }), {}),
    )
    check('restauración: 13 cuentas contables', finalCounts['finance.ledger_accounts'] === 13, finalCounts['finance.ledger_accounts'])
    check(
      'restauración: auditoría y sesiones al baseline',
      finalCounts['audit.audit_events'] === summary.baseline['audit.audit_events'] &&
        finalCounts['auth.sessions'] === summary.baseline['auth.sessions'] &&
        finalCounts['auth.login_attempts'] === summary.baseline['auth.login_attempts'],
      {
        audit: { before: summary.baseline['audit.audit_events'], after: finalCounts['audit.audit_events'] },
        sessions: { before: summary.baseline['auth.sessions'], after: finalCounts['auth.sessions'] },
        attempts: { before: summary.baseline['auth.login_attempts'], after: finalCounts['auth.login_attempts'] },
      },
    )

    console.log('\nSUMMARY', JSON.stringify({ checks: checks.length, failures, finalCounts, audit: summary.auditMap }, null, 2))
    await client.end()
    process.exit(failures === 0 ? 0 : 1)
  })
  .catch(async (error) => {
    console.error('E2E ERROR', error)
    try {
      await cleanup()
    } catch (cleanupError) {
      console.error('CLEANUP ERROR', cleanupError)
    }
    try { await client.end() } catch {}
    process.exit(1)
  })
