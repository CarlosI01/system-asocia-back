/* Prueba HTTP real de cierre de backend (Puntos 15 y 16). */
require('dotenv').config()
const { Client } = require('pg')

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:4599/api/v1'
const START = new Date()
const SOCIO_EMAIL = 'socio@asocia.demo.ec'
const ADMIN_EMAIL = 'admin@asocia.local'
const TREASURER_EMAIL = 'tesorero@asocia.local'
const ORIGINAL_SOCIO_PASSWORD = 'Asocia2026'
const CHANGED_SOCIO_PASSWORD = 'NuevaClave2026'
const RESET_SOCIO_PASSWORD = 'Restablecida2026'
const PERIOD = '2026-11'

const client = new Client({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
  connectionTimeoutMillis: 5000,
  query_timeout: 15000,
})

const checks = []
let failures = 0
let baseline = null
let insertedNotificationIds = []
let accounts = {}

function check(name, condition, details) {
  const ok = Boolean(condition)
  checks.push({ name, ok })

  if (!ok) failures += 1

  console.log(
    `${ok ? 'PASS' : 'FAIL'}\t${name}${
      details === undefined ? '' : `\t${truncate(JSON.stringify(details))}`
    }`,
  )

  return ok
}

function truncate(value) {
  return value.length > 600 ? `${value.slice(0, 600)}...` : value
}

async function q(sql, params = []) {
  const result = await client.query(sql, params)
  return result.rows
}

async function count(table) {
  const rows = await q(`select count(*)::int as n from ${table}`)
  return rows[0].n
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

  return {
    status: response.status,
    body,
    text,
    headers: response.headers,
  }
}

async function login(email, password) {
  return api('POST', '/auth/login', { body: { email, password } })
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${BASE}/health`)

      if (response.ok) return true
    } catch {
      // Servidor aún no disponible.
    }

    await new Promise((resolve) => setTimeout(resolve, 500))
  }

  throw new Error(`El servidor ${BASE} no respondió.`)
}

async function snapshot() {
  const [counts] = await q(
    `select
       (select count(*)::int from audit.audit_events) as audit_events,
       (select count(*)::int from auth.sessions) as sessions,
       (select count(*)::int from auth.refresh_tokens) as refresh_tokens,
       (select count(*)::int from auth.recovery_challenges) as recovery_challenges,
       (select count(*)::int from auth.login_attempts) as login_attempts,
       (select count(*)::int from notifications.member_notifications) as notifications`,
  )

  const users = await q(
    `select u.id,
            u.email_normalized,
            u.failed_attempts,
            u.locked_until,
            u.credentials_changed_at,
            u.tokens_valid_after,
            u.last_login_at,
            pc.password_hash,
            pc.changed_at as password_changed_at,
            pc.must_reset
     from auth.users u
     join auth.password_credentials pc on pc.user_id = u.id
     order by u.email_normalized`,
  )

  return { counts, users }
}

async function accountFor(email) {
  const rows = await q(
    `select u.id as user_id,
            u.person_id,
            m.id as member_id
     from auth.users u
     left join core.members m on m.person_id = u.person_id
     where u.email_normalized = $1`,
    [email],
  )

  if (!rows[0]) throw new Error(`No se encontró la cuenta ${email}`)
  return rows[0]
}

async function seedNotifications() {
  const rows = await q(
    `insert into notifications.member_notifications
       (member_id, kind, title, message)
     values
       ($1, 'contributions', 'Aportación pendiente', 'Tienes una aportación pendiente del período.'),
       ($1, 'contributions', 'Aportación registrada', 'Se registró tu aportación del período.'),
       ($1, 'insurance', 'Póliza activa', 'Tu cobertura de seguro está activa.')
     returning id`,
    [accounts.socio.member_id],
  )

  insertedNotificationIds = rows.map((row) => row.id)

  const adminRows = await q(
    `insert into notifications.member_notifications
       (member_id, kind, title, message)
     values ($1, 'members', 'Notificación administrativa', 'Aviso solo para administración.')
     returning id`,
    [accounts.admin.member_id],
  )

  insertedNotificationIds.push(...adminRows.map((row) => row.id))
}

async function restoreBaseline() {
  if (!baseline) return

  await q(`delete from notifications.member_notifications where id = any($1::uuid[])`, [
    insertedNotificationIds,
  ])

  await q(`delete from auth.recovery_challenges where created_at >= $1`, [START])
  await q(`delete from auth.refresh_tokens where issued_at >= $1`, [START])
  await q(`delete from auth.sessions where created_at >= $1`, [START])
  await q(`delete from auth.login_attempts where attempted_at >= $1`, [START])
  await q(`delete from audit.audit_events where occurred_at >= $1`, [START])

  for (const user of baseline.users) {
    await q(
      `update auth.users
       set failed_attempts = $2,
           locked_until = $3,
           credentials_changed_at = $4,
           tokens_valid_after = $5,
           last_login_at = $6
       where id = $1`,
      [
        user.id,
        user.failed_attempts,
        user.locked_until,
        user.credentials_changed_at,
        user.tokens_valid_after,
        user.last_login_at,
      ],
    )

    await q(
      `update auth.password_credentials
       set password_hash = $2,
           changed_at = $3,
           must_reset = $4
       where user_id = $1`,
      [user.id, user.password_hash, user.password_changed_at, user.must_reset],
    )
  }
}

async function verifyBaselineRestored() {
  const current = await snapshot()

  check(
    'base restaurada: audit_events al baseline',
    current.counts.audit_events === baseline.counts.audit_events,
    { baseline: baseline.counts.audit_events, current: current.counts.audit_events },
  )
  check(
    'base restaurada: sessions al baseline',
    current.counts.sessions === baseline.counts.sessions,
    { baseline: baseline.counts.sessions, current: current.counts.sessions },
  )
  check(
    'base restaurada: refresh_tokens al baseline',
    current.counts.refresh_tokens === baseline.counts.refresh_tokens,
    { baseline: baseline.counts.refresh_tokens, current: current.counts.refresh_tokens },
  )
  check(
    'base restaurada: recovery_challenges al baseline',
    current.counts.recovery_challenges === baseline.counts.recovery_challenges,
    {
      baseline: baseline.counts.recovery_challenges,
      current: current.counts.recovery_challenges,
    },
  )
  check(
    'base restaurada: login_attempts al baseline',
    current.counts.login_attempts === baseline.counts.login_attempts,
    { baseline: baseline.counts.login_attempts, current: current.counts.login_attempts },
  )
  check(
    'base restaurada: notifications al baseline',
    current.counts.notifications === baseline.counts.notifications,
    {
      baseline: baseline.counts.notifications,
      current: current.counts.notifications,
    },
  )

  const socioBaseline = baseline.users.find((user) => user.email_normalized === SOCIO_EMAIL)
  const socioCurrent = current.users.find((user) => user.email_normalized === SOCIO_EMAIL)

  check(
    'base restaurada: hash de contraseña del socio',
    socioBaseline?.password_hash === socioCurrent?.password_hash,
  )

  check(
    'base restaurada: credenciales del socio (must_reset)',
    socioBaseline?.must_reset === socioCurrent?.must_reset,
  )
}

async function main() {
  await client.connect()
  await waitForHealth()

  baseline = await snapshot()
  accounts = {
    admin: await accountFor(ADMIN_EMAIL),
    socio: await accountFor(SOCIO_EMAIL),
    treasurer: await accountFor(TREASURER_EMAIL),
  }

  console.log('BASELINE', JSON.stringify(baseline.counts))

  // ---------------------------------------------------------------- Health
  const health = await api('GET', '/health')
  check('health 200', health.status === 200 && health.body?.status === 'ok', health.body)

  // ---------------------------------------------------------------- Login base
  const adminLogin = await login(ADMIN_EMAIL, 'Admin1234')
  check(
    'login admin 200 + accessToken + refreshToken',
    adminLogin.status === 200 &&
      Boolean(adminLogin.body?.accessToken) &&
      Boolean(adminLogin.body?.refreshToken),
    { status: adminLogin.status, keys: Object.keys(adminLogin.body || {}) },
  )
  const adminToken = adminLogin.body?.accessToken

  const socioLogin = await login(SOCIO_EMAIL, ORIGINAL_SOCIO_PASSWORD)
  check(
    'login socio 200 + refreshToken',
    socioLogin.status === 200 && Boolean(socioLogin.body?.refreshToken),
    socioLogin.status,
  )
  const socioToken = socioLogin.body?.accessToken

  // ---------------------------------------------------------------- Notificaciones
  await seedNotifications()

  const list = await api('GET', '/notifications?page=1&limit=20', { token: socioToken })
  check(
    'notificaciones: listar propias 200 (3)',
    list.status === 200 && list.body?.data?.length === 3 && list.body?.meta?.unread === 3,
    { status: list.status, total: list.body?.meta?.total, unread: list.body?.meta?.unread },
  )

  const listUnread = await api('GET', '/notifications?filter=unread', { token: socioToken })
  const listRead = await api('GET', '/notifications?filter=read', { token: socioToken })
  check(
    'notificaciones: filtro unread=3 y read=0',
    listUnread.body?.meta?.total === 3 && listRead.body?.meta?.total === 0,
    { unread: listUnread.body?.meta?.total, read: listRead.body?.meta?.total },
  )

  const notificationId = list.body?.data?.[0]?.id
  const marked = await api('PATCH', `/notifications/${notificationId}/read`, {
    token: socioToken,
  })
  const readAt = marked.body?.data?.readAt
  check(
    'notificaciones: marcar leída 200 (readAt)',
    marked.status === 200 && marked.body?.data?.read === true && Boolean(readAt),
    { status: marked.status, readAt },
  )

  const markedAgain = await api('PATCH', `/notifications/${notificationId}/read`, {
    token: socioToken,
  })
  check(
    'notificaciones: marcar leída es idempotente',
    markedAgain.status === 200 && markedAgain.body?.data?.readAt === readAt,
  )

  const unreadCount = await api('GET', '/notifications/unread-count', { token: socioToken })
  check(
    'notificaciones: unread-count=2',
    unreadCount.status === 200 && unreadCount.body?.data?.unread === 2,
    unreadCount.body?.data,
  )

  const readAllByKind = await api('POST', '/notifications/read-all', {
    token: socioToken,
    body: { kind: 'contributions' },
  })
  check(
    'notificaciones: read-all por kind actualiza 1',
    readAllByKind.status === 200 && readAllByKind.body?.data?.updated === 1,
    readAllByKind.body?.data,
  )

  const readAll = await api('POST', '/notifications/read-all', { token: socioToken, body: {} })
  check(
    'notificaciones: read-all total actualiza 1 y deja 0 no leídas',
    readAll.status === 200 &&
      readAll.body?.data?.updated === 1 &&
      readAll.body?.data?.unread === 0,
    readAll.body?.data,
  )

  const adminNotificationId = (
    await q(
      `select id from notifications.member_notifications where member_id = $1 limit 1`,
      [accounts.admin.member_id],
    )
  )[0]?.id

  const foreignMark = await api('PATCH', `/notifications/${adminNotificationId}/read`, {
    token: socioToken,
  })
  check(
    'notificaciones: marcar ajena 403',
    foreignMark.status === 403 && foreignMark.body?.code === 'FORBIDDEN',
    { status: foreignMark.status, code: foreignMark.body?.code },
  )

  const foreignList = await api(
    'GET',
    `/notifications?memberId=${accounts.admin.member_id}`,
    { token: socioToken },
  )
  check(
    'notificaciones: listar otro socio 403',
    foreignList.status === 403 && foreignList.body?.code === 'FORBIDDEN',
    foreignList.status,
  )

  const adminViewSocio = await api(
    'GET',
    `/notifications?memberId=${accounts.socio.member_id}`,
    { token: adminToken },
  )
  check(
    'notificaciones: admin consulta a socio 200',
    adminViewSocio.status === 200 && adminViewSocio.body?.meta?.total === 3,
    { status: adminViewSocio.status, total: adminViewSocio.body?.meta?.total },
  )

  // ---------------------------------------------------------------- Reportes
  const reportKeys = [
    'summary',
    'fund-statement',
    'loan-portfolio',
    'contributions',
    'insurance',
    'governance',
  ]

  for (const key of reportKeys) {
    const report = await api('GET', `/reports/${key}?period=${PERIOD}`, {
      token: adminToken,
    })
    check(
      `reportes: ${key} 200 con datos reales`,
      report.status === 200 &&
        Boolean(report.body?.data) &&
        report.body?.meta?.reportKey === key,
      { status: report.status, keys: Object.keys(report.body?.data || {}) },
    )
  }

  const fundReport = await api('GET', `/reports/fund-statement?period=${PERIOD}`, {
    token: adminToken,
  })
  check(
    'reportes: fund-statement incluye los 4 fondos reales',
    fundReport.status === 200 && (fundReport.body?.data?.funds?.length ?? 0) >= 4,
    fundReport.body?.data?.funds?.map((fund) => fund.code),
  )

  const contributionReport = await api('GET', `/reports/contributions?period=${PERIOD}`, {
    token: adminToken,
  })
  check(
    'reportes: contributions incluye aportaciones por socio',
    contributionReport.status === 200 &&
      (contributionReport.body?.data?.rows?.length ?? 0) >= 1,
    { rows: contributionReport.body?.data?.rows?.length },
  )

  const csv = await api('GET', `/reports/fund-statement?period=${PERIOD}&format=csv`, {
    token: adminToken,
  })
  check(
    'reportes: exportación CSV 200',
    csv.status === 200 &&
      String(csv.headers.get('content-type')).includes('text/csv') &&
      String(csv.headers.get('content-disposition')).includes('attachment'),
    {
      status: csv.status,
      contentType: csv.headers.get('content-type'),
      disposition: csv.headers.get('content-disposition'),
    },
  )

  const treasurerLogin = await login(TREASURER_EMAIL, ORIGINAL_SOCIO_PASSWORD)
  const treasurerToken = treasurerLogin.body?.accessToken
  const treasurerReport = await api('GET', `/reports/fund-statement?period=${PERIOD}`, {
    token: treasurerToken,
  })
  check(
    'reportes: tesorero con reports.view 200',
    treasurerReport.status === 200,
    treasurerReport.status,
  )

  const socioReport = await api('GET', `/reports/summary?period=${PERIOD}`, {
    token: socioToken,
  })
  check(
    'reportes: socio sin permiso 403',
    socioReport.status === 403 && socioReport.body?.code === 'FORBIDDEN',
    { status: socioReport.status, code: socioReport.body?.code },
  )

  // ---------------------------------------------------------------- Auditoría
  const auditAll = await api('GET', '/audit/events?page=1&limit=10', { token: adminToken })
  check(
    'auditoría: admin 200 y eventos reales',
    auditAll.status === 200 && (auditAll.body?.meta?.total ?? 0) >= 1,
    { status: auditAll.status, total: auditAll.body?.meta?.total },
  )

  const auditByAction = await api('GET', '/audit/events?eventType=auth.login', {
    token: adminToken,
  })
  check(
    'auditoría: filtro por acción auth.login',
    auditByAction.status === 200 &&
      (auditByAction.body?.data?.length ?? 0) >= 1 &&
      auditByAction.body.data.every((event) => event.action === 'auth.login'),
    { status: auditByAction.status, total: auditByAction.body?.meta?.total },
  )

  const today = new Date().toISOString().slice(0, 10)
  const auditByEntityActor = await api(
    'GET',
    `/audit/events?entitySchema=auth&entityTable=users&actorUserId=${accounts.admin.user_id}&from=${today}&to=${today}`,
    { token: adminToken },
  )
  check(
    'auditoría: filtros entidad + actor + rango de fechas',
    auditByEntityActor.status === 200 &&
      (auditByEntityActor.body?.data?.length ?? 0) >= 1 &&
      auditByEntityActor.body.data.every(
        (event) =>
          event.entity.schema === 'auth' && event.entity.table === 'users',
      ),
    {
      status: auditByEntityActor.status,
      total: auditByEntityActor.body?.meta?.total,
    },
  )

  const auditMember = await api('GET', '/audit/events', { token: socioToken })
  check(
    'auditoría: socio 403',
    auditMember.status === 403 && auditMember.body?.code === 'FORBIDDEN',
    { status: auditMember.status, code: auditMember.body?.code },
  )

  // ---------------------------------------------------------------- Refresh rotativo
  const refreshLogin = await login(SOCIO_EMAIL, ORIGINAL_SOCIO_PASSWORD)
  const oldRefresh = refreshLogin.body?.refreshToken
  check('refresh: login inicial entrega refreshToken', refreshLogin.status === 200 && Boolean(oldRefresh))

  const rotated = await api('POST', '/auth/refresh', {
    body: { refreshToken: oldRefresh },
  })
  const newRefresh = rotated.body?.refreshToken
  check(
    'refresh: rotación 200 con nuevo access y refresh',
    rotated.status === 200 &&
      Boolean(rotated.body?.accessToken) &&
      Boolean(newRefresh) &&
      newRefresh !== oldRefresh,
    { status: rotated.status, rotated: newRefresh !== oldRefresh },
  )

  const meAfterRotate = await api('GET', '/auth/me', {
    token: rotated.body?.accessToken,
  })
  check(
    'refresh: nuevo accessToken válido antes del reuso',
    meAfterRotate.status === 200 && meAfterRotate.body?.user?.email === SOCIO_EMAIL,
    meAfterRotate.status,
  )

  const reuse = await api('POST', '/auth/refresh', {
    body: { refreshToken: oldRefresh },
  })
  check(
    'refresh: reuso del token viejo 401 SESSION_REVOKED',
    reuse.status === 401 && reuse.body?.code === 'SESSION_REVOKED',
    { status: reuse.status, code: reuse.body?.code },
  )

  const familyToken = await api('POST', '/auth/refresh', {
    body: { refreshToken: newRefresh },
  })
  check(
    'refresh: familia revocada rechaza el token nuevo 401',
    familyToken.status === 401 && familyToken.body?.code === 'SESSION_REVOKED',
    { status: familyToken.status, code: familyToken.body?.code },
  )

  const meAfterFamily = await api('GET', '/auth/me', {
    token: rotated.body?.accessToken,
  })
  check(
    'refresh: accessToken de la familia revocada 401',
    meAfterFamily.status === 401 &&
      meAfterFamily.body?.code === 'SESSION_REVOKED',
    { status: meAfterFamily.status, code: meAfterFamily.body?.code },
  )

  // ---------------------------------------------------------------- Cambio de contraseña
  const changeLogin = await login(SOCIO_EMAIL, ORIGINAL_SOCIO_PASSWORD)
  const changeToken = changeLogin.body?.accessToken
  const otherSession = await login(SOCIO_EMAIL, ORIGINAL_SOCIO_PASSWORD)
  const otherToken = otherSession.body?.accessToken

  const wrongCurrent = await api('POST', '/auth/change-password', {
    token: changeToken,
    body: { currentPassword: 'Incorrecta123', newPassword: CHANGED_SOCIO_PASSWORD },
  })
  check(
    'change-password: contraseña actual incorrecta 422',
    wrongCurrent.status === 422 && wrongCurrent.body?.code === 'INVALID_CURRENT_PASSWORD',
    { status: wrongCurrent.status, code: wrongCurrent.body?.code },
  )

  const changed = await api('POST', '/auth/change-password', {
    token: changeToken,
    body: {
      currentPassword: ORIGINAL_SOCIO_PASSWORD,
      newPassword: CHANGED_SOCIO_PASSWORD,
    },
  })
  check(
    'change-password: cambio 200 y revoca otras sesiones',
    changed.status === 200 &&
      changed.body?.data?.changed === true &&
      changed.body?.data?.revokedOtherSessions >= 1,
    { status: changed.status, data: changed.body?.data },
  )

  const otherMe = await api('GET', '/auth/me', { token: otherToken })
  check(
    'change-password: otra sesión revocada 401',
    otherMe.status === 401 && otherMe.body?.code === 'SESSION_REVOKED',
    { status: otherMe.status, code: otherMe.body?.code },
  )

  const currentMe = await api('GET', '/auth/me', { token: changeToken })
  check('change-password: sesión actual sigue activa 200', currentMe.status === 200)

  const oldPasswordLogin = await login(SOCIO_EMAIL, ORIGINAL_SOCIO_PASSWORD)
  check(
    'change-password: contraseña anterior ya no válida',
    oldPasswordLogin.status === 401 && oldPasswordLogin.body?.code === 'INVALID_CREDENTIALS',
    oldPasswordLogin.status,
  )

  const changedPasswordLogin = await login(SOCIO_EMAIL, CHANGED_SOCIO_PASSWORD)
  check(
    'change-password: contraseña nueva válida 200',
    changedPasswordLogin.status === 200,
    changedPasswordLogin.status,
  )
  const preResetToken = changedPasswordLogin.body?.accessToken

  // ---------------------------------------------------------------- Reset de contraseña
  const forgot = await api('POST', '/auth/forgot-password', {
    body: { email: SOCIO_EMAIL },
  })
  const resetToken = forgot.headers.get('x-password-reset-token')
  check(
    'reset: forgot-password 204 con token temporal de desarrollo',
    forgot.status === 204 && Boolean(resetToken),
    { status: forgot.status, hasToken: Boolean(resetToken) },
  )

  const reset = await api('POST', '/auth/reset-password', {
    body: { token: resetToken, password: RESET_SOCIO_PASSWORD },
  })
  check('reset: reset-password 204', reset.status === 204, reset.status)

  const reuseReset = await api('POST', '/auth/reset-password', {
    body: { token: resetToken, password: RESET_SOCIO_PASSWORD },
  })
  check(
    'reset: token reutilizado 422 RESET_TOKEN_USED',
    reuseReset.status === 422 && reuseReset.body?.code === 'RESET_TOKEN_USED',
    { status: reuseReset.status, code: reuseReset.body?.code },
  )

  const invalidReset = await api('POST', '/auth/reset-password', {
    body: {
      token: '00000000-0000-4000-8000-000000000000.invalid-secret',
      password: RESET_SOCIO_PASSWORD,
    },
  })
  check(
    'reset: token inválido 422 INVALID_RESET_TOKEN',
    invalidReset.status === 422 && invalidReset.body?.code === 'INVALID_RESET_TOKEN',
    { status: invalidReset.status, code: invalidReset.body?.code },
  )

  const preResetMe = await api('GET', '/auth/me', { token: preResetToken })
  check(
    'reset: sesiones previas revocadas 401',
    preResetMe.status === 401 && preResetMe.body?.code === 'SESSION_REVOKED',
    { status: preResetMe.status, code: preResetMe.body?.code },
  )

  const changedLoginAfterReset = await login(SOCIO_EMAIL, CHANGED_SOCIO_PASSWORD)
  check(
    'reset: contraseña anterior al reset ya no válida',
    changedLoginAfterReset.status === 401,
    changedLoginAfterReset.status,
  )

  const resetLogin = await login(SOCIO_EMAIL, RESET_SOCIO_PASSWORD)
  check(
    'reset: contraseña restablecida válida 200',
    resetLogin.status === 200,
    resetLogin.status,
  )
}

async function run() {
  try {
    await main()
  } catch (error) {
    failures += 1
    console.error('FAIL\tEjecución abortada')
    console.error(error)
  } finally {
    try {
      await restoreBaseline()
      await verifyBaselineRestored()
    } catch (error) {
      failures += 1
      console.error('FAIL\tRestauración de la base')
      console.error(error)
    }

    await client.end().catch(() => {})
    console.log(
      `\nRESUMEN\t${checks.filter((item) => item.ok).length}/${checks.length} comprobaciones correctas`,
    )

    if (failures > 0) process.exitCode = 1
  }
}

run()
