/* Prueba end-to-end real: Portal del Socio <-> Panel Administrativo. */
const { randomUUID } = require('node:crypto')
const { Client } = require('pg')

const API = 'http://127.0.0.1:4100/api/v1'
const MEMBER_EMAIL = 'socio@asocia.demo.ec'
const MEMBER_PASSWORD = 'Asocia2026'
const ADMIN_EMAIL = 'admin@asocia.local'
const ADMIN_PASSWORD = 'Admin1234'
const PURPOSE = `[E2E Portal] Sincronización ${new Date().toISOString()}`

function key(prefix) {
  return `${prefix}-${randomUUID()}`
}

async function call(path, { method = 'GET', token, body, idempotencyKey } = {}) {
  const headers = { Accept: 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey

  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  const text = await response.text()
  let payload = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    payload = text
  }

  if (!response.ok) {
    const error = new Error(`${method} ${path} -> ${response.status}: ${payload?.message ?? payload?.detail ?? text}`)
    error.status = response.status
    error.payload = payload
    throw error
  }

  return payload
}

async function login(email, password) {
  return call('/auth/login', {
    method: 'POST',
    body: { email, password },
    idempotencyKey: key('e2e-login'),
  })
}

async function main() {
  const checks = []
  const check = (name, condition, detail) => {
    checks.push({ name, ok: Boolean(condition), detail })
    if (!condition) throw new Error(`Falló: ${name} (${JSON.stringify(detail)})`)
  }

  const memberSession = await login(MEMBER_EMAIL, MEMBER_PASSWORD)
  const adminSession = await login(ADMIN_EMAIL, ADMIN_PASSWORD)
  const memberToken = memberSession.accessToken
  const adminToken = adminSession.accessToken

  check('member login', memberSession.user.roles.includes('member'), memberSession.user.roles)
  check('admin login', adminSession.user.roles.includes('admin'), adminSession.user.roles)

  const profile = await call('/members/me', { token: memberToken })
  const member = profile.data
  check('members/me devuelve ficha propia', member.member.memberCode === 'AS-002', member.member.memberCode)
  check('saldo real de aportaciones', Number(member.financial.savings.balance) > 0, member.financial.savings.balance)
  check('préstamo real activo', member.financial.loans.active >= 1, member.financial.loans)
  check('seguro real activo', member.financial.insurance.activeCoverages >= 1, member.financial.insurance)

  const savings = await call(`/savings/members/${member.member.id}`, { token: memberToken })
  check('savings devuelve saldo y obligaciones', savings.data.balance === member.financial.savings.balance, savings.data.balance)

  const noticesBefore = await call('/notifications/unread-count', { token: memberToken })

  const settings = await call('/credit/settings', { token: memberToken })
  check('política de crédito activa', Boolean(settings.data.activePolicyId), settings.data.activePolicyId)

  const eligibility = await call('/credit/eligibility/evaluate', {
    method: 'POST',
    token: memberToken,
    body: {
      memberId: member.member.id,
      policyId: settings.data.activePolicyId,
      amount: '300.00',
      termMonths: 6,
      monthlyIncome: '600.00',
      monthlyExpenses: '200.00',
      monthlyDebts: '0.00',
    },
    idempotencyKey: key('e2e-eligibility'),
  })
  check('elegibilidad real favorable', eligibility.data.eligible === true, eligibility.data.reasons)

  const created = await call('/credit/applications', {
    method: 'POST',
    token: memberToken,
    body: {
      memberId: member.member.id,
      policyId: settings.data.activePolicyId,
      amount: '300.00',
      termMonths: 6,
      purpose: PURPOSE,
      monthlyIncome: '600.00',
      monthlyExpenses: '200.00',
      monthlyDebts: '0.00',
      submit: true,
    },
    idempotencyKey: key('e2e-application'),
  })
  const application = created.data
  check(
    'solicitud del portal registrada',
    application.applicationCode && ['submitted', 'evaluating'].includes(application.status),
    { code: application.applicationCode, status: application.status },
  )

  const adminList = await call(
    `/credit/applications?memberId=${member.member.id}&limit=100`,
    { token: adminToken },
  )
  const visible = adminList.data.find((item) => item.id === application.id)
  check('la solicitud aparece en el panel administrativo', Boolean(visible), application.id)

  const evaluated = await call(`/credit/applications/${application.id}/evaluate`, {
    method: 'POST',
    token: adminToken,
    body: { note: '[E2E] Evaluación desde el panel administrativo' },
    idempotencyKey: key('e2e-evaluate'),
  })
  check('evaluación administrativa', evaluated.data.status === 'evaluating', evaluated.data.status)

  const recommended = await call(`/credit/applications/${application.id}/recommendation`, {
    method: 'POST',
    token: adminToken,
    body: {
      recommendation: 'favorable',
      note: '[E2E] Recomendación favorable',
      recommendedAmount: '300.00',
    },
    idempotencyKey: key('e2e-recommend'),
  })
  check('recomendación administrativa', recommended.data.status === 'recommended', recommended.data.status)

  const decided = await call(`/credit/applications/${application.id}/decision`, {
    method: 'POST',
    token: adminToken,
    body: {
      decision: 'approve',
      note: '[E2E] Aprobación desde el panel administrativo',
      amountApproved: '300.00',
    },
    idempotencyKey: key('e2e-decision'),
  })
  check('decisión administrativa aprobada', decided.data.status === 'approved', decided.data.status)

  const memberApplications = await call(
    `/credit/applications?memberId=${member.member.id}&limit=100`,
    { token: memberToken },
  )
  const memberView = memberApplications.data.find((item) => item.id === application.id)
  check('el socio ve el estado actualizado', memberView?.status === 'approved', memberView?.status)

  const noticesAfter = await call('/notifications?limit=100', { token: memberToken })
  const notification = noticesAfter.data.find(
    (item) =>
      item.relatedEntity?.id === application.id &&
      item.title === 'Solicitud de crédito aprobada',
  )
  check('el socio recibe notificación de aprobación', Boolean(notification), notification?.title)
  check(
    'el contador de no leídas aumentó',
    noticesAfter.meta.unread > noticesBefore.data.unread,
    { before: noticesBefore.data.unread, after: noticesAfter.meta.unread },
  )

  if (notification) {
    const marked = await call(`/notifications/${notification.id}/read`, {
      method: 'PATCH',
      token: memberToken,
      idempotencyKey: key('e2e-notification-read'),
    })
    check('marcar notificación como leída', marked.data.read === true, marked.data.read)
  }

  const client = new Client({
    host: '127.0.0.1',
    port: 15432,
    user: 'app_user',
    password: 'oracle2002@',
    database: 'app_dev',
  })
  await client.connect()
  try {
    await client.query('BEGIN')
    await client.query('DELETE FROM notifications.member_notifications WHERE related_entity_id = $1', [application.id])
    await client.query('DELETE FROM credit.application_documents WHERE application_id = $1', [application.id])
    await client.query('DELETE FROM credit.application_document_requests WHERE application_id = $1', [application.id])
    await client.query('DELETE FROM credit.application_status_events WHERE application_id = $1', [application.id])
    await client.query('DELETE FROM credit.application_recommendations WHERE application_id = $1', [application.id])
    await client.query('DELETE FROM credit.application_decisions WHERE application_id = $1', [application.id])
    await client.query('DELETE FROM credit.eligibility_evaluations WHERE application_id = $1', [application.id])
    await client.query('DELETE FROM credit.loan_applications WHERE id = $1', [application.id])
    await client.query('DELETE FROM audit.audit_events WHERE entity_id = $1', [application.id])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    await client.end()
  }

  const afterCleanup = await call(`/credit/applications?memberId=${member.member.id}&limit=100`, {
    token: memberToken,
  })
  check(
    'limpieza del registro temporal',
    !afterCleanup.data.some((item) => item.id === application.id),
    application.id,
  )

  console.log(JSON.stringify({
    ok: true,
    member: { email: MEMBER_EMAIL, memberCode: member.member.memberCode },
    application: { id: application.id, code: application.applicationCode, finalStatus: memberView?.status },
    notification: notification?.title,
    unread: { before: noticesBefore.data.unread, after: noticesAfter.meta.unread },
    checks,
  }, null, 2))
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
