const { Client } = require('C:/Users/user/Documents/Caja de Ahorro/backend/node_modules/pg')

const BASE = process.env.API_URL ?? 'http://127.0.0.1:4100/api/v1'
const ADMIN_EMAIL = 'admin@asocia.local'
const ADMIN_PASSWORD = 'Admin1234'
const SOCIO_EMAIL = 'socio@asocia.demo.ec'
const SOCIO_PASSWORD = 'Asocia2026'
const runId = `e2e-${Date.now()}`

const results = []
let adminToken = null
let originalRoles = null
let originalMin = null
let configTouched = false
let rolesTouched = false
const createdReceiptIds = new Set()
const createdBatchIds = new Set()
const dueRestores = []

function ok(name, detail = '') {
  results.push({ ok: true, name, detail })
  console.log(`OK  ${name}${detail ? ` — ${detail}` : ''}`)
}

function fail(name, detail = '') {
  results.push({ ok: false, name, detail })
  console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  throw new Error(`${name}: ${detail}`)
}

function assert(condition, name, detail = '') {
  if (!condition) fail(name, detail)
  ok(name, detail)
}

async function request(path, options = {}) {
  const headers = {
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
    ...(options.headers ?? {}),
  }
  const response = await fetch(`${BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const text = await response.text()
  let body = text
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    // CSV or texto plano
  }
  return { status: response.status, body, text, headers: response.headers }
}

function receiptFrom(body) {
  return body?.data ?? body
}

async function main() {
  const db = new Client({
    host: '127.0.0.1',
    port: 15432,
    user: 'app_user',
    password: 'oracle2002@',
    database: 'app_dev',
  })
  await db.connect()

  const memberRows = await db.query(
    `select member_code, id from core.members where member_code = any($1::text[])`,
    [['AS-002', 'AS-006', 'AS-007']],
  )
  const members = Object.fromEntries(memberRows.rows.map((row) => [row.member_code, row.id]))

  try {
    // 1. Autenticación y permisos
    const login = await request('/auth/login', {
      method: 'POST',
      body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
    })
    assert(login.status === 200, 'Login administrador', `HTTP ${login.status}`)
    adminToken = login.body.accessToken ?? login.body.data?.accessToken
    assert(Boolean(adminToken), 'Token administrador presente')

    const me = await request('/auth/me', { token: adminToken })
    assert(me.status === 200, 'GET /auth/me', `HTTP ${me.status}`)
    const permissions =
      me.body.user?.permissions ??
      me.body.data?.user?.permissions ??
      me.body.data?.permissions ??
      me.body.permissions ??
      []
    for (const permission of ['credit.profit_distribute', 'savings.collect', 'treasury.read']) {
      assert(permissions.includes(permission), `Admin tiene ${permission}`)
    }

    // 2. Configuración del mínimo
    const config = await request('/configuration', { token: adminToken })
    assert(config.status === 200, 'GET /configuration', `HTTP ${config.status}`)
    originalMin = config.body.data.montoMinimoFondoVoluntario
    const setMin = await request('/configuration', {
      method: 'PUT',
      token: adminToken,
      body: {
        montoMinimoFondoVoluntario: '10.00',
        reason: `${runId} mínimo de prueba`,
      },
    })
    assert(setMin.status === 200, 'PUT mínimo fondo voluntario', `HTTP ${setMin.status}`)
    configTouched = true

    // 3. Depósito bajo mínimo
    const lowMin = await request('/savings/voluntary-deposits', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': `${runId}-low-min` },
      body: {
        memberId: members['AS-006'],
        amount: '5.00',
        method: 'cash',
        occurredAt: '2026-11-01',
        note: `${runId} bajo mínimo`,
      },
    })
    assert(lowMin.status === 422, 'Depósito bajo mínimo rechazado', `HTTP ${lowMin.status}`)
    assert(
      lowMin.body?.code === 'VOLUNTARY_DEPOSIT_BELOW_MINIMUM',
      'Código VOLUNTARY_DEPOSIT_BELOW_MINIMUM',
      lowMin.body?.code,
    )

    // 4. Depósito válido AS-006
    const depositKey = `${runId}-deposit-as006`
    const depositBody = {
      memberId: members['AS-006'],
      amount: '100.00',
      method: 'cash',
      occurredAt: '2026-11-01',
      note: `${runId} depósito AS-006`,
    }
    const deposit = await request('/savings/voluntary-deposits', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': depositKey },
      body: depositBody,
    })
    assert(deposit.status === 201, 'Depósito voluntario AS-006', `HTTP ${deposit.status}`)
    const depositReceipt = receiptFrom(deposit.body)
    createdReceiptIds.add(depositReceipt.id)
    assert(depositReceipt.medioPago === 'EFECTIVO', 'Depósito registra EFECTIVO', depositReceipt.medioPago)
    assert(depositReceipt.capital === '100.00', 'Depósito separa capital', depositReceipt.capital)

    const replay = await request('/savings/voluntary-deposits', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': depositKey },
      body: depositBody,
    })
    assert(replay.status === 200, 'Replay idempotente depósito', `HTTP ${replay.status}`)
    assert(receiptFrom(replay.body).id === depositReceipt.id, 'Replay devuelve el mismo comprobante')
    assert(
      /^COM-\d{4}-\d{6}$/.test(depositReceipt.receiptNumber),
      'Comprobante nuevo usa secuencia COM-YYYY-NNNNNN',
      depositReceipt.receiptNumber,
    )

    // 4.1 Movimiento unificado de cuentas SEPS
    const today = new Date().toISOString().slice(0, 10)

    const certificateWithdrawal = await request('/savings/account-movements', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': `${runId}-certificate-withdrawal` },
      body: {
        memberId: members['AS-007'],
        accountType: 'contribution_certificate',
        direction: 'withdrawal',
        amount: '5.00',
        method: 'cash',
        valueDate: today,
        period: '2026-11',
      },
    })
    assert(
      certificateWithdrawal.status === 422,
      'Retiro de certificados rechazado',
      `HTTP ${certificateWithdrawal.status}`,
    )
    assert(
      certificateWithdrawal.body?.code === 'CERTIFICATE_WITHDRAWAL_NOT_ALLOWED',
      'Código CERTIFICATE_WITHDRAWAL_NOT_ALLOWED',
      certificateWithdrawal.body?.code,
    )

    const dueBefore = await db.query(
      `select id, paid_amount::text as paid_amount, status
         from savings.contribution_dues
        where member_id = $1 and period_key = '2026-11'`,
      [members['AS-007']],
    )
    if (dueBefore.rows[0]) {
      dueRestores.push(dueBefore.rows[0])
    }

    const certificateDeposit = await request('/savings/account-movements', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': `${runId}-certificate-deposit` },
      body: {
        memberId: members['AS-007'],
        accountType: 'contribution_certificate',
        direction: 'deposit',
        amount: '15.00',
        method: 'cash',
        valueDate: '2026-11-28',
        period: '2026-11',
        note: `${runId} aportación por cuenta unificada`,
      },
    })
    assert(
      certificateDeposit.status === 201,
      'Depósito a certificados por cuenta unificada',
      `HTTP ${certificateDeposit.status} ${certificateDeposit.body?.code ?? ''}`,
    )
    const certificateReceipt = receiptFrom(certificateDeposit.body)
    createdReceiptIds.add(certificateReceipt.id)
    assert(
      /^COM-\d{4}-\d{6}$/.test(certificateReceipt.receiptNumber),
      'Certificado genera comprobante COM',
      certificateReceipt.receiptNumber,
    )
    const dueAfter = await db.query(
      `select paid_amount::text as paid_amount, status
         from savings.contribution_dues
        where member_id = $1 and period_key = '2026-11'`,
      [members['AS-007']],
    )
    assert(
      dueAfter.rows[0]?.paid_amount === '25.00' && dueAfter.rows[0]?.status === 'paid',
      'Certificado actualiza la obligación del período',
      `${dueAfter.rows[0]?.paid_amount} ${dueAfter.rows[0]?.status}`,
    )

    const ordinaryDeposit = await request('/savings/account-movements', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': `${runId}-ordinary-deposit` },
      body: {
        memberId: members['AS-006'],
        accountType: 'ordinary_savings',
        direction: 'deposit',
        amount: '10.00',
        method: 'bank_transfer',
        valueDate: today,
        note: `${runId} ahorro ordinario`,
      },
    })
    assert(
      ordinaryDeposit.status === 201,
      'Depósito a ahorro ordinario',
      `HTTP ${ordinaryDeposit.status} ${ordinaryDeposit.body?.code ?? ''}`,
    )
    const ordinaryDepositReceipt = receiptFrom(ordinaryDeposit.body)
    createdReceiptIds.add(ordinaryDepositReceipt.id)
    assert(ordinaryDepositReceipt.medioPago === 'TRANSFERENCIA', 'Ahorro ordinario registra TRANSFERENCIA')

    const ordinaryWithdrawal = await request('/savings/account-movements', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': `${runId}-ordinary-withdrawal` },
      body: {
        memberId: members['AS-006'],
        accountType: 'ordinary_savings',
        direction: 'withdrawal',
        amount: '5.00',
        method: 'cash',
        valueDate: today,
        note: `${runId} retiro ahorro ordinario`,
      },
    })
    assert(
      ordinaryWithdrawal.status === 201,
      'Retiro de ahorro ordinario en cierre anual',
      `HTTP ${ordinaryWithdrawal.status} ${ordinaryWithdrawal.body?.code ?? ''}`,
    )
    const ordinaryWithdrawalReceipt = receiptFrom(ordinaryWithdrawal.body)
    createdReceiptIds.add(ordinaryWithdrawalReceipt.id)
    assert(ordinaryWithdrawalReceipt.medioPago === 'EFECTIVO', 'Ahorro ordinario registra EFECTIVO')

    const unifiedVoluntary = await request('/savings/account-movements', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': `${runId}-unified-voluntary` },
      body: {
        memberId: members['AS-007'],
        accountType: 'voluntary_credit_fund',
        direction: 'deposit',
        amount: '10.00',
        method: 'bank_transfer',
        valueDate: today,
        note: `${runId} fondo voluntario unificado`,
      },
    })
    assert(
      unifiedVoluntary.status === 201,
      'Depósito voluntario por cuenta unificada',
      `HTTP ${unifiedVoluntary.status} ${unifiedVoluntary.body?.code ?? ''}`,
    )
    createdReceiptIds.add(receiptFrom(unifiedVoluntary.body).id)

    // 5. Depósitos para otros socios
    const depositAs007 = await request('/savings/voluntary-deposits', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': `${runId}-deposit-as007` },
      body: {
        memberId: members['AS-007'],
        amount: '50.00',
        method: 'bank_transfer',
        occurredAt: '2026-11-15',
        note: `${runId} depósito AS-007`,
      },
    })
    assert(depositAs007.status === 201, 'Depósito voluntario AS-007', `HTTP ${depositAs007.status}`)
    createdReceiptIds.add(receiptFrom(depositAs007.body).id)
    assert(receiptFrom(depositAs007.body).medioPago === 'TRANSFERENCIA', 'Transferencia normalizada')

    const depositAs002 = await request('/savings/voluntary-deposits', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': `${runId}-deposit-as002` },
      body: {
        memberId: members['AS-002'],
        amount: '50.00',
        method: 'cash',
        occurredAt: '2026-11-20',
        note: `${runId} depósito AS-002`,
      },
    })
    assert(depositAs002.status === 201, 'Depósito voluntario AS-002', `HTTP ${depositAs002.status}`)
    createdReceiptIds.add(receiptFrom(depositAs002.body).id)

    // 6. Saldos separados
    const savingsAs006 = await request(`/savings/members/${members['AS-006']}`, { token: adminToken })
    assert(savingsAs006.status === 200, 'GET saldo AS-006', `HTTP ${savingsAs006.status}`)
    assert(
      savingsAs006.body.data.balances.voluntaryCreditFund === '100.00',
      'AS-006 saldo voluntario 100.00',
      savingsAs006.body.data.balances.voluntaryCreditFund,
    )

    const savingsAs002 = await request(`/savings/members/${members['AS-002']}`, { token: adminToken })
    assert(savingsAs002.status === 200, 'GET saldo AS-002', `HTTP ${savingsAs002.status}`)
    assert(
      Number(savingsAs002.body.data.balances.blocked) >= 50,
      'AS-002 tiene fondos bloqueados por crédito activo',
      savingsAs002.body.data.balances.blocked,
    )
    assert(
      savingsAs002.body.data.balances.available.voluntaryCreditFund === '0.00',
      'AS-002 fondo voluntario disponible 0.00',
      savingsAs002.body.data.balances.available.voluntaryCreditFund,
    )

    const fundDetail = await request('/savings/voluntary-fund', { token: adminToken })
    assert(fundDetail.status === 200, 'GET detalle enriquecido fondo voluntario', `HTTP ${fundDetail.status}`)
    const as007Fund = (fundDetail.body.data ?? []).find((row) => row.memberId === members['AS-007'])
    assert(Boolean(as007Fund), 'Detalle incluye AS-007')
    assert(
      Number(as007Fund.contributed) >= 60,
      'Detalle informa total aportado',
      as007Fund.contributed,
    )
    assert(
      typeof as007Fund.daysInFund === 'number' && as007Fund.firstDepositOn,
      'Detalle informa primer depósito y días en el fondo',
      `${as007Fund.firstDepositOn} / ${as007Fund.daysInFund}`,
    )
    assert(
      typeof as007Fund.profits === 'string' && typeof as007Fund.lastMovementOn === 'string',
      'Detalle informa rendimientos y último movimiento',
    )

    // 7. Retiro bloqueado y retiro válido
    const blockedWithdrawal = await request('/savings/voluntary-withdrawals', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': `${runId}-blocked-withdrawal` },
      body: {
        memberId: members['AS-002'],
        amount: '10.00',
        method: 'cash',
        occurredAt: '2026-11-25',
        note: `${runId} retiro bloqueado`,
      },
    })
    assert(blockedWithdrawal.status === 422, 'Retiro bloqueado rechazado', `HTTP ${blockedWithdrawal.status}`)
    assert(
      blockedWithdrawal.body?.code === 'INSUFFICIENT_VOLUNTARY_FUND_AVAILABLE',
      'Código INSUFFICIENT_VOLUNTARY_FUND_AVAILABLE',
      blockedWithdrawal.body?.code,
    )

    const withdrawal = await request('/savings/voluntary-withdrawals', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': `${runId}-withdrawal-as006` },
      body: {
        memberId: members['AS-006'],
        amount: '20.00',
        method: 'bank_transfer',
        occurredAt: '2026-11-25',
        note: `${runId} retiro AS-006`,
      },
    })
    assert(withdrawal.status === 201, 'Retiro voluntario AS-006', `HTTP ${withdrawal.status}`)
    const withdrawalReceipt = receiptFrom(withdrawal.body)
    createdReceiptIds.add(withdrawalReceipt.id)
    assert(withdrawalReceipt.medioPago === 'TRANSFERENCIA', 'Retiro registra TRANSFERENCIA')
    assert(withdrawalReceipt.capital === '20.00', 'Retiro separa capital')

    // 8. Extracto filtrado por cuenta
    const statement = await request(
      `/savings/members/${members['AS-006']}/statement?accountType=voluntary_credit_fund&page=1&limit=20`,
      { token: adminToken },
    )
    assert(statement.status === 200, 'Extracto fondo voluntario', `HTTP ${statement.status}`)
    const voluntaryEntries = statement.body.data ?? []
    assert(
      voluntaryEntries.length === 2,
      'Extracto contiene depósito y retiro',
      `filas ${voluntaryEntries.length}`,
    )
    assert(
      voluntaryEntries.every((entry) => entry.accountType === 'voluntary_credit_fund'),
      'Extracto solo incluye cuenta voluntaria',
    )
    assert(
      voluntaryEntries.every((entry) => typeof entry.valueDate === 'string' && entry.valueDate.length === 10),
      'Extracto devuelve fecha valor',
    )

    // 9. Previsualización y distribución de rendimientos
    const preview = await request('/credit/profit-distributions/preview', {
      method: 'POST',
      token: adminToken,
      body: { period: '2026-11', totalAmount: '100.00' },
    })
    assert(preview.status === 200, 'Preview distribución', `HTTP ${preview.status}`)
    const previewRows = preview.body.data.allocations ?? []
    assert(previewRows.length >= 3, 'Preview incluye socios con saldo voluntario', `filas ${previewRows.length}`)
    const previewSum = previewRows.reduce((sum, row) => sum + Number(row.allocatedAmount), 0)
    assert(Math.abs(previewSum - 100) < 0.0001, 'Preview suma 100.00', previewSum.toFixed(2))

    const distributionKey = `${runId}-distribution`
    const distribution = await request('/credit/profit-distributions', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': distributionKey },
      body: { period: '2026-11', totalAmount: '100.00', notes: `${runId} rendimientos` },
    })
    assert(
      distribution.status === 201,
      'Distribución de rendimientos',
      `HTTP ${distribution.status} ${distribution.body?.code ?? ''} ${distribution.body?.detail ?? ''}`,
    )
    const batch = distribution.body.data
    createdBatchIds.add(batch.id)
    assert(batch.allocations.length >= 3, 'Distribución genera asignaciones', `filas ${batch.allocations.length}`)
    const distributionSum = batch.allocations.reduce((sum, row) => sum + Number(row.allocatedAmount), 0)
    assert(Math.abs(distributionSum - 100) < 0.0001, 'Distribución suma 100.00', distributionSum.toFixed(2))
    assert(
      batch.allocations.every((row) => row.receipt?.receiptNumber && row.receipt.interest === row.allocatedAmount),
      'Cada asignación tiene comprobante e interés separado',
    )
    assert(
      batch.allocations.every((row) => /^COM-\d{4}-\d{6}$/.test(row.receipt?.receiptNumber ?? '')),
      'Rendimientos generan comprobantes COM',
    )

    const distributionReplay = await request('/credit/profit-distributions', {
      method: 'POST',
      token: adminToken,
      headers: { 'Idempotency-Key': distributionKey },
      body: { period: '2026-11', totalAmount: '100.00', notes: `${runId} rendimientos` },
    })
    assert(distributionReplay.status === 200, 'Replay distribución', `HTTP ${distributionReplay.status}`)
    assert(distributionReplay.body.data.id === batch.id, 'Replay devuelve el mismo lote')

    const list = await request('/credit/profit-distributions?period=2026-11&page=1&limit=20', {
      token: adminToken,
    })
    assert(list.status === 200, 'Listado de distribuciones', `HTTP ${list.status}`)
    assert(
      (list.body.data ?? []).some((row) => row.id === batch.id),
      'Listado contiene el lote creado',
    )

    // 10. Reportes y CSV
    for (const key of ['savings-accounts', 'profit-distributions', 'receipts']) {
      const report = await request(`/reports/${key}?period=2026-11`, { token: adminToken })
      assert(report.status === 200, `Reporte ${key}`, `HTTP ${report.status}`)
    }
    const csv = await request('/reports/receipts?period=2026-11&format=csv', { token: adminToken })
    assert(csv.status === 200, 'CSV de comprobantes', `HTTP ${csv.status}`)
    assert(
      String(csv.headers.get('content-type') ?? '').includes('text/csv'),
      'CSV devuelve text/csv',
      csv.headers.get('content-type'),
    )

    // 11. Rol auditor de solo lectura
    const currentRoles = await request(`/members/${members['AS-002']}/roles`, { token: adminToken })
    assert(currentRoles.status === 200, 'GET roles AS-002', `HTTP ${currentRoles.status}`)
    originalRoles = (currentRoles.body.data?.roles ?? currentRoles.body.data ?? [])
      .map((role) => (typeof role === 'string' ? role : role.code))
      .filter(Boolean)

    const setAuditor = await request(`/members/${members['AS-002']}/roles`, {
      method: 'PUT',
      token: adminToken,
      body: { roleCodes: ['auditor_contador'], reason: `${runId} prueba auditor` },
    })
    assert(setAuditor.status === 200, 'Asignar rol auditor_contador', `HTTP ${setAuditor.status}`)
    rolesTouched = true

    const auditorLogin = await request('/auth/login', {
      method: 'POST',
      body: { email: SOCIO_EMAIL, password: SOCIO_PASSWORD },
    })
    assert(auditorLogin.status === 200, 'Login auditor', `HTTP ${auditorLogin.status}`)
    const auditorToken = auditorLogin.body.accessToken ?? auditorLogin.body.data?.accessToken
    assert(Boolean(auditorToken), 'Token auditor presente')

    const auditorMe = await request('/auth/me', { token: auditorToken })
    const auditorPermissions =
      auditorMe.body.user?.permissions ??
      auditorMe.body.data?.user?.permissions ??
      auditorMe.body.data?.permissions ??
      auditorMe.body.permissions ??
      []
    assert(auditorPermissions.includes('members.read'), 'Auditor tiene members.read')
    assert(auditorPermissions.includes('fines.read'), 'Auditor tiene fines.read')
    assert(!auditorPermissions.includes('savings.collect'), 'Auditor no tiene savings.collect')
    assert(!auditorPermissions.includes('credit.profit_distribute'), 'Auditor no distribuye rendimientos')

    const auditorMembers = await request('/members?page=1&limit=5', { token: auditorToken })
    assert(auditorMembers.status === 200, 'Auditor consulta socios', `HTTP ${auditorMembers.status}`)
    const auditorFund = await request('/savings/voluntary-fund', { token: auditorToken })
    assert(auditorFund.status === 200, 'Auditor consulta fondo voluntario', `HTTP ${auditorFund.status}`)
    const auditorCsv = await request('/reports/receipts?period=2026-11&format=csv', {
      token: auditorToken,
    })
    assert(auditorCsv.status === 200, 'Auditor descarga CSV', `HTTP ${auditorCsv.status}`)
    const auditorFine = await request('/fines?page=1&limit=5', { token: auditorToken })
    assert(auditorFine.status === 200, 'Auditor consulta multas', `HTTP ${auditorFine.status}`)

    const auditorDeposit = await request('/savings/voluntary-deposits', {
      method: 'POST',
      token: auditorToken,
      headers: { 'Idempotency-Key': `${runId}-auditor-deposit` },
      body: {
        memberId: members['AS-006'],
        amount: '10.00',
        method: 'cash',
        occurredAt: '2026-11-26',
      },
    })
    assert(auditorDeposit.status === 403, 'Auditor no puede depositar', `HTTP ${auditorDeposit.status}`)

    const auditorMovement = await request('/savings/account-movements', {
      method: 'POST',
      token: auditorToken,
      headers: { 'Idempotency-Key': `${runId}-auditor-account-movement` },
      body: {
        memberId: members['AS-006'],
        accountType: 'ordinary_savings',
        direction: 'deposit',
        amount: '5.00',
        method: 'cash',
        valueDate: today,
      },
    })
    assert(
      auditorMovement.status === 403,
      'Auditor no puede crear movimientos de cuenta',
      `HTTP ${auditorMovement.status}`,
    )

    const auditorDistribution = await request('/credit/profit-distributions/preview', {
      method: 'POST',
      token: auditorToken,
      body: { period: '2026-11', totalAmount: '10.00' },
    })
    assert(
      auditorDistribution.status === 403,
      'Auditor no puede distribuir rendimientos',
      `HTTP ${auditorDistribution.status}`,
    )
  } finally {
    // Restaurar configuración y roles
    if (configTouched && adminToken && originalMin !== null) {
      const reset = await request('/configuration', {
        method: 'PUT',
        token: adminToken,
        body: {
          montoMinimoFondoVoluntario: originalMin,
          reason: `${runId} restaurar configuración`,
        },
      })
      if (reset.status === 200) ok('Configuración restaurada', originalMin)
      else fail('Restaurar configuración', `HTTP ${reset.status}`)
    }

    if (rolesTouched && adminToken && originalRoles?.length) {
      const restore = await request(`/members/${members['AS-002']}/roles`, {
        method: 'PUT',
        token: adminToken,
        body: { roleCodes: originalRoles, reason: `${runId} restaurar roles` },
      })
      if (restore.status === 200) ok('Roles restaurados', originalRoles.join(', '))
      else fail('Restaurar roles', `HTTP ${restore.status}`)
    }

    // Limpieza de datos financieros de prueba
    if (createdBatchIds.size > 0) {
      const batchIds = [...createdBatchIds]
      const receiptRows = await db.query(
        `select receipt_id from finance.profit_distribution_allocations where batch_id = any($1::uuid[])`,
        [batchIds],
      )
      for (const row of receiptRows.rows) if (row.receipt_id) createdReceiptIds.add(row.receipt_id)
    }

    const receiptIds = [...createdReceiptIds]
    let journalEntryIds = []
    if (receiptIds.length > 0) {
      const rows = await db.query(
        `select journal_entry_id from finance.payment_receipts where id = any($1::uuid[]) and journal_entry_id is not null`,
        [receiptIds],
      )
      journalEntryIds = rows.rows.map((row) => row.journal_entry_id).filter(Boolean)
    }

    if (createdBatchIds.size > 0) {
      await db.query(
        `delete from finance.profit_distribution_allocations where batch_id = any($1::uuid[])`,
        [[...createdBatchIds]],
      )
    }

    if (journalEntryIds.length > 0) {
      await db.query(
        `delete from savings.savings_entries
          where journal_line_id in (
            select id from finance.journal_lines where journal_entry_id = any($1::uuid[])
          )`,
        [journalEntryIds],
      )
    }

    if (receiptIds.length > 0) {
      await db.query(`delete from finance.payment_allocations where receipt_id = any($1::uuid[])`, [
        receiptIds,
      ])
    }

    for (const due of dueRestores) {
      await db.query(
        `update savings.contribution_dues
            set paid_amount = $1, status = $2
          where id = $3`,
        [due.paid_amount, due.status, due.id],
      )
    }

    if (receiptIds.length > 0) {
      await db.query(`delete from finance.payment_receipts where id = any($1::uuid[])`, [receiptIds])
    }

    if (createdBatchIds.size > 0) {
      await db.query(`delete from finance.profit_distribution_batches where id = any($1::uuid[])`, [
        [...createdBatchIds],
      ])
    }

    if (journalEntryIds.length > 0) {
      await db.query(`delete from finance.journal_lines where journal_entry_id = any($1::uuid[])`, [
        journalEntryIds,
      ])
      await db.query(`delete from finance.journal_entries where id = any($1::uuid[])`, [journalEntryIds])
    }

    if (receiptIds.length > 0 || createdBatchIds.size > 0) {
      const relatedIds = [...receiptIds, ...createdBatchIds]
      await db.query(`delete from notifications.member_notifications where related_entity_id = any($1::uuid[])`, [
        relatedIds,
      ])
    }

    await db.query(
      `delete from audit.idempotency_requests
        where operation = any($1::text[])
          and created_at >= now() - interval '2 hours'`,
      [[
        'savings.contribution.create',
        'savings.voluntary_deposit.create',
        'savings.voluntary_withdrawal.create',
        'treasury.movement.create',
        'credit.profit_distribution.create',
      ]],
    )

    await db.query(
      `delete from savings.member_savings_accounts account
        where account.member_id = any($1::uuid[])
          and account.account_type = 'voluntary_credit_fund'
          and not exists (
            select 1 from savings.savings_entries entry
             where entry.savings_account_id = account.id
          )
          and not exists (
            select 1 from savings.contribution_dues due
             where due.savings_account_id = account.id
          )`,
      [[members['AS-002'], members['AS-006'], members['AS-007']]],
    )

    await db.end()
  }

  const failures = results.filter((item) => !item.ok)
  console.log(`\nRESUMEN: ${results.length - failures.length}/${results.length} comprobaciones correctas`)
  if (failures.length > 0) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
