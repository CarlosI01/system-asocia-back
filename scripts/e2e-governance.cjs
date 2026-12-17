require('dotenv').config()
const { Client } = require('pg')

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:4491/api/v1'
const START = new Date().toISOString()
const IDEMPOTENCY_KEY = `gov-e2e-${Date.now()}`

const ASSOCIATION_ID = 'ca9a44f5-b088-4dd3-a4c9-6b1c01fa92bb'
const SOCIO_ID = '0f9b9523-de9c-4c4c-bcfc-ed13afdb29bc'
const TREASURER_ID = '7b8958fc-d90e-46dc-b1b4-eb7d0ae3d4fa'

const client = new Client({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
})

const checks = []
let failures = 0
let originalPolicies = []

function check(name, condition, details) {
  const ok = Boolean(condition)
  checks.push({ name, ok })
  if (!ok) failures += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}\t${name}${details === undefined ? '' : `\t${truncate(JSON.stringify(details))}`}`)
  return ok
}

function truncate(value) {
  return value.length > 700 ? `${value.slice(0, 700)}...` : value
}

function isoDaysFromNow(days, hour = 10) {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() + days)
  date.setUTCHours(hour, 0, 0, 0)
  return date.toISOString()
}

function todayIso() {
  return new Date().toISOString().slice(0, 10)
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
  check(
    `login ${email}`,
    response.status === 200 && Boolean(response.body?.accessToken),
    response.status,
  )
  return response.body?.accessToken
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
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

async function count(table) {
  const rows = await client.query(`SELECT count(*)::int AS n FROM ${table}`)
  return rows.rows[0].n
}

async function counts() {
  const tables = [
    'governance.activities',
    'governance.activity_assignees',
    'governance.meetings',
    'governance.meeting_invitees',
    'governance.meeting_responses',
    'governance.attendance_records',
    'governance.meeting_justifications',
    'governance.meeting_minutes',
    'governance.meeting_agreements',
    'governance.meeting_documents',
    'governance.fines',
    'governance.fine_policies',
    'finance.payment_receipts',
    'finance.payment_allocations',
    'finance.journal_entries',
    'finance.journal_lines',
    'audit.idempotency_requests',
    'audit.audit_events',
    'auth.sessions',
    'auth.login_attempts',
  ]

  const result = {}
  for (const table of tables) result[table] = await count(table)
  return result
}

async function fineCashBalance() {
  const rows = await client.query(
    `SELECT COALESCE(SUM(line.debit - line.credit), 0)::text AS balance
       FROM finance.journal_lines line
       INNER JOIN finance.journal_entries entry ON entry.id = line.journal_entry_id
       INNER JOIN finance.ledger_accounts account ON account.id = line.account_id
      WHERE account.code = 'FINE-CASH' AND entry.status = 'posted'`,
  )
  return rows.rows[0].balance
}

async function snapshotPolicies() {
  const result = await client.query(
    `SELECT id, association_id, version, enabled, fine_amount::text, mandatory_meeting_types,
            justification_days, requires_approval, effective_from::text, effective_to::text, approved_by
       FROM governance.fine_policies
      WHERE association_id = $1
      ORDER BY version`,
    [ASSOCIATION_ID],
  )
  return result.rows
}

async function restorePolicies() {
  const keepIds = originalPolicies.map((policy) => policy.id)
  await client.query(
    'DELETE FROM governance.fine_policies WHERE association_id = $1 AND NOT (id = ANY($2::uuid[]))',
    [ASSOCIATION_ID, keepIds],
  )

  for (const policy of originalPolicies) {
    await client.query(
      `UPDATE governance.fine_policies
          SET version = $2,
              enabled = $3,
              fine_amount = $4,
              mandatory_meeting_types = $5::jsonb,
              justification_days = $6,
              requires_approval = $7,
              effective_from = $8,
              effective_to = $9,
              approved_by = $10
        WHERE id = $1`,
      [
        policy.id,
        policy.version,
        policy.enabled,
        policy.fine_amount,
        JSON.stringify(policy.mandatory_meeting_types),
        policy.justification_days,
        policy.requires_approval,
        policy.effective_from,
        policy.effective_to,
        policy.approved_by,
      ],
    )
  }
}

async function cleanup() {
  try {
    await client.query('ROLLBACK')
  } catch {
    // No había transacción abierta.
  }

  const meetingRows = await client.query(
    'SELECT id FROM governance.meetings WHERE association_id = $1 AND created_at >= $2',
    [ASSOCIATION_ID, START],
  )
  const meetingIds = meetingRows.rows.map((row) => row.id)

  const activityRows = await client.query(
    'SELECT id FROM governance.activities WHERE association_id = $1 AND created_at >= $2',
    [ASSOCIATION_ID, START],
  )
  const activityIds = activityRows.rows.map((row) => row.id)

  let fineIds = []
  let receiptIds = []
  let entryIds = []

  if (meetingIds.length > 0) {
    fineIds = (
      await client.query('SELECT id FROM governance.fines WHERE meeting_id = ANY($1::uuid[])', [
        meetingIds,
      ])
    ).rows.map((row) => row.id)
  }

  if (fineIds.length > 0) {
    receiptIds = (
      await client.query(
        'SELECT DISTINCT receipt_id FROM finance.payment_allocations WHERE fine_id = ANY($1::uuid[])',
        [fineIds],
      )
    ).rows.map((row) => row.receipt_id)
  }

  if (receiptIds.length > 0) {
    entryIds = (
      await client.query(
        'SELECT journal_entry_id FROM finance.payment_receipts WHERE id = ANY($1::uuid[]) AND journal_entry_id IS NOT NULL',
        [receiptIds],
      )
    ).rows.map((row) => row.journal_entry_id)
  }

  await client.query('BEGIN')

  try {

  if (receiptIds.length > 0) {
    await client.query('DELETE FROM finance.payment_allocations WHERE receipt_id = ANY($1::uuid[])', [
      receiptIds,
    ])
    await client.query('DELETE FROM finance.payment_receipts WHERE id = ANY($1::uuid[])', [
      receiptIds,
    ])
  }

  if (entryIds.length > 0) {
    await client.query('DELETE FROM finance.journal_lines WHERE journal_entry_id = ANY($1::uuid[])', [
      entryIds,
    ])
    await client.query('DELETE FROM finance.journal_entries WHERE id = ANY($1::uuid[])', [entryIds])
  }

  if (meetingIds.length > 0) {
    await client.query('DELETE FROM governance.fines WHERE meeting_id = ANY($1::uuid[])', [
      meetingIds,
    ])
    await client.query(
      'DELETE FROM governance.meeting_justifications WHERE meeting_id = ANY($1::uuid[])',
      [meetingIds],
    )
    await client.query(
      'DELETE FROM governance.attendance_records WHERE meeting_id = ANY($1::uuid[])',
      [meetingIds],
    )
    await client.query(
      'DELETE FROM governance.meeting_responses WHERE meeting_id = ANY($1::uuid[])',
      [meetingIds],
    )
    await client.query('DELETE FROM governance.meeting_minutes WHERE meeting_id = ANY($1::uuid[])', [
      meetingIds,
    ])
    await client.query(
      'DELETE FROM governance.meeting_agreements WHERE meeting_id = ANY($1::uuid[])',
      [meetingIds],
    )
    await client.query(
      'DELETE FROM governance.meeting_documents WHERE meeting_id = ANY($1::uuid[])',
      [meetingIds],
    )
    await client.query('DELETE FROM governance.meeting_invitees WHERE meeting_id = ANY($1::uuid[])', [
      meetingIds,
    ])
    await client.query('DELETE FROM governance.meetings WHERE id = ANY($1::uuid[])', [meetingIds])
  }

  if (activityIds.length > 0) {
    await client.query(
      'DELETE FROM governance.activity_assignees WHERE activity_id = ANY($1::uuid[])',
      [activityIds],
    )
    await client.query('DELETE FROM governance.activities WHERE id = ANY($1::uuid[])', [
      activityIds,
    ])
  }

  await restorePolicies()

  await client.query("DELETE FROM audit.idempotency_requests WHERE operation = 'governance.fine.pay'")
  await client.query('DELETE FROM audit.audit_events WHERE occurred_at >= $1', [START])
  await client.query('DELETE FROM auth.sessions WHERE created_at >= $1', [START])
  await client.query('DELETE FROM auth.login_attempts WHERE attempted_at >= $1', [START])

    await client.query('COMMIT')
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // La transacción ya fue abortada por PostgreSQL.
    }
    throw error
  }
}

async function findFineId(token, meetingId, memberId) {
  const response = await api(
    'GET',
    `/fines?meetingId=${meetingId}&memberId=${memberId}&limit=100`,
    { token },
  )
  return response.body?.data?.[0]?.id ?? null
}

async function main() {
  await waitForHealth()
  await client.connect()

  const baseline = await counts()
  originalPolicies = await snapshotPolicies()
  const cashBaseline = await fineCashBalance()
  console.log('BASELINE', JSON.stringify({ counts: baseline, cash: cashBaseline }))

  const admin = await login('admin@asocia.local', 'Admin1234')
  const socio = await login('socio@asocia.demo.ec', 'Asocia2026')
  const treasurer = await login('tesorero@asocia.local', 'Asocia2026')

  // --------------------------- Control de acceso ---------------------------
  const socioActivities = await api('GET', '/governance/activities', { token: socio })
  check(
    'socio sin governance.read en /governance/activities -> 403',
    socioActivities.status === 403,
    socioActivities.body,
  )

  const adminActivities = await api('GET', '/governance/activities', { token: admin })
  check(
    'admin en /governance/activities -> 200',
    adminActivities.status === 200 && Array.isArray(adminActivities.body?.data),
    adminActivities.status,
  )

  const socioRules = await api('PUT', '/governance/fine-rules', {
    token: socio,
    body: { enabled: true },
  })
  check('socio en PUT /governance/fine-rules -> 403', socioRules.status === 403, socioRules.body)

  // ------------------------------ Actividades -----------------------------
  const activityCreate = await api('POST', '/governance/activities', {
    token: admin,
    body: {
      title: 'Actividad E2E de gobernanza',
      description: 'Actividad temporal creada por la prueba HTTP.',
      date: isoDaysFromNow(1, 9),
      dueAt: isoDaysFromNow(2, 18),
      priority: 'high',
      assigneeIds: [SOCIO_ID],
    },
  })
  check('POST /governance/activities -> 201', activityCreate.status === 201, activityCreate.body)
  const activityId = activityCreate.body?.data?.id

  const activityUpdate = await api('PATCH', `/governance/activities/${activityId}`, {
    token: admin,
    body: { title: 'Actividad E2E reprogramada', status: 'in_progress', note: 'Reprogramada' },
  })
  check(
    'PATCH /governance/activities/:id -> 200 y estado in_progress',
    activityUpdate.status === 200 && activityUpdate.body?.data?.status === 'in_progress',
    activityUpdate.body?.data,
  )

  const activityStatus = await api('POST', `/governance/activities/${activityId}/status`, {
    token: admin,
    body: { status: 'completed', note: 'Finalizada en prueba' },
  })
  check(
    'POST /governance/activities/:id/status -> 200 completed',
    activityStatus.status === 200 && activityStatus.body?.data?.status === 'completed',
    activityStatus.body?.data,
  )

  const activityDetail = await api('GET', `/governance/activities/${activityId}`, { token: admin })
  check(
    'GET /governance/activities/:id incluye asignado',
    activityDetail.status === 200 &&
      activityDetail.body?.data?.assignees?.length === 1 &&
      activityDetail.body?.data?.assignees?.[0]?.memberId === SOCIO_ID,
    activityDetail.body?.data,
  )

  // --------------------------- Reglas de multa ----------------------------
  const rulesBefore = await api('GET', '/governance/fine-rules', { token: admin })
  check('GET /governance/fine-rules -> 200', rulesBefore.status === 200, rulesBefore.status)

  const rulesUpdate = await api('PUT', '/governance/fine-rules', {
    token: admin,
    body: {
      enabled: true,
      fineAmount: '5.00',
      mandatoryMeetingTypes: ['assembly'],
      justificationDays: 3,
      requiresApproval: true,
      reason: 'Configuración E2E',
    },
  })
  check(
    'PUT /governance/fine-rules -> 200 habilitada',
    rulesUpdate.status === 200 &&
      rulesUpdate.body?.data?.enabled === true &&
      rulesUpdate.body?.data?.fineAmount === '5.00' &&
      rulesUpdate.body?.data?.mandatoryMeetingTypes?.includes('assembly'),
    rulesUpdate.body?.data,
  )

  // ------------------------------- Reuniones ------------------------------
  const meetingCreate = await api('POST', '/governance/meetings', {
    token: admin,
    body: {
      title: 'Asamblea E2E',
      type: 'assembly',
      date: isoDaysFromNow(1, 10),
      endsAt: isoDaysFromNow(1, 12),
      mode: 'in_person',
      location: 'Sala E2E',
      description: 'Reunión temporal de la prueba HTTP.',
      agenda: ['Constitución', 'Aprobación de multas'],
      confirmationDeadline: isoDaysFromNow(1, 9),
      inviteeIds: [SOCIO_ID, TREASURER_ID],
      documentIds: [],
    },
  })
  check(
    'POST /governance/meetings -> 201 draft con 2 convocados',
    meetingCreate.status === 201 &&
      meetingCreate.body?.data?.status === 'draft' &&
      meetingCreate.body?.data?.invitees?.length === 2,
    meetingCreate.body?.data,
  )
  const meetingId = meetingCreate.body?.data?.id
  const meetingVersion = meetingCreate.body?.data?.version

  const meetingList = await api('GET', '/governance/meetings?limit=50', { token: admin })
  check(
    'GET /governance/meetings -> 200 incluye la reunión',
    meetingList.status === 200 &&
      meetingList.body?.data?.some((meeting) => meeting.id === meetingId),
    meetingList.body?.meta,
  )

  const meetingUpdate = await api('PATCH', `/governance/meetings/${meetingId}`, {
    token: admin,
    body: { location: 'Sala E2E actualizada', version: meetingVersion },
  })
  check(
    'PATCH /governance/meetings/:id en borrador con versión -> 200',
    meetingUpdate.status === 200 && meetingUpdate.body?.data?.location === 'Sala E2E actualizada',
    meetingUpdate.body?.data,
  )

  const publish = await api('POST', `/governance/meetings/${meetingId}/publish`, { token: admin })
  check(
    'POST /governance/meetings/:id/publish -> 200 published',
    publish.status === 200 && publish.body?.data?.status === 'published',
    publish.body?.data?.status,
  )

  const publishAgain = await api('POST', `/governance/meetings/${meetingId}/publish`, {
    token: admin,
  })
  check('publicar dos veces -> 409', publishAgain.status === 409, publishAgain.body?.code)

  const socioMeetings = await api('GET', '/meetings', { token: socio })
  check(
    'GET /meetings del socio -> 200 incluye la reunión',
    socioMeetings.status === 200 &&
      socioMeetings.body?.data?.some((meeting) => meeting.id === meetingId),
    socioMeetings.body?.meta,
  )

  const socioMeetingDetail = await api('GET', `/meetings/${meetingId}`, { token: socio })
  check(
    'GET /meetings/:id del socio invitado -> 200',
    socioMeetingDetail.status === 200 && socioMeetingDetail.body?.data?.id === meetingId,
    socioMeetingDetail.status,
  )

  const confirmResponse = await api('POST', `/meetings/${meetingId}/responses`, {
    token: socio,
    body: { response: 'confirm' },
  })
  check(
    'POST /meetings/:id/responses confirm -> 200',
    confirmResponse.status === 200 && confirmResponse.body?.data?.response?.response === 'confirm',
    confirmResponse.body?.data?.response,
  )

  const declineResponse = await api('POST', `/meetings/${meetingId}/responses`, {
    token: admin,
    body: {
      response: 'cannot-attend',
      justification: 'El administrador no fue convocado, por lo que debe ser rechazado.',
    },
  })
  check('respuesta de un no invitado -> 403', declineResponse.status === 403, declineResponse.body)


  // -------------------------------- Asistencia ----------------------------
  const attendanceBulk = await api('PUT', `/governance/meetings/${meetingId}/attendance`, {
    token: admin,
    body: {
      records: [
        { memberId: SOCIO_ID, status: 'absent', note: 'No se presentó' },
        { memberId: TREASURER_ID, status: 'absent', note: 'No se presentó' },
      ],
    },
  })
  check(
    'PUT asistencia masiva -> 200 con 2 ausentes',
    attendanceBulk.status === 200 &&
      attendanceBulk.body?.data?.length === 2 &&
      attendanceBulk.body?.data?.every((record) => record.status === 'absent'),
    attendanceBulk.body?.data,
  )

  const attendanceRepeat = await api('PUT', `/governance/meetings/${meetingId}/attendance`, {
    token: admin,
    body: {
      records: [
        { memberId: SOCIO_ID, status: 'absent', note: 'No se presentó' },
        { memberId: TREASURER_ID, status: 'absent', note: 'No se presentó' },
      ],
    },
  })
  const attendanceCount = (
    await client.query('SELECT count(*)::int AS n FROM governance.attendance_records WHERE meeting_id = $1', [
      meetingId,
    ])
  ).rows[0].n
  check(
    'registro repetido no duplica asistencia (2 filas)',
    attendanceRepeat.status === 200 && attendanceCount === 2,
    { status: attendanceRepeat.status, attendanceCount },
  )

  const attendanceIndividual = await api('POST', `/governance/meetings/${meetingId}/attendance`, {
    token: admin,
    body: { memberId: SOCIO_ID, status: 'absent', note: 'Actualización individual' },
  })
  check(
    'POST asistencia individual -> 200 sin duplicar',
    attendanceIndividual.status === 200 && attendanceIndividual.body?.data?.length === 2,
    attendanceIndividual.body?.data,
  )

  const justifiedWithoutApproval = await api('PUT', `/governance/meetings/${meetingId}/attendance`, {
    token: admin,
    body: { records: [{ memberId: SOCIO_ID, status: 'justified' }] },
  })
  check(
    'asistencia justificada sin justificación aprobada -> 422',
    justifiedWithoutApproval.status === 422 &&
      justifiedWithoutApproval.body?.code === 'JUSTIFICATION_NOT_APPROVED',
    justifiedWithoutApproval.body,
  )

  // --------------------------- Justificaciones ----------------------------
  const socioJustification = await api('POST', '/governance/justifications', {
    token: socio,
    body: {
      meetingId,
      explanation: 'El socio tuvo una emergencia familiar documentada.',
    },
  })
  check(
    'socio POST /governance/justifications (propia) -> 201 pending',
    socioJustification.status === 201 && socioJustification.body?.data?.status === 'pending',
    socioJustification.body?.data,
  )
  const socioJustificationId = socioJustification.body?.data?.id

  const duplicateJustification = await api('POST', '/governance/justifications', {
    token: socio,
    body: {
      meetingId,
      explanation: 'Segundo intento de justificación para la misma reunión.',
    },
  })
  check(
    'justificación duplicada pendiente -> 409',
    duplicateJustification.status === 409 &&
      duplicateJustification.body?.code === 'JUSTIFICATION_ALREADY_PENDING',
    duplicateJustification.body,
  )

  const treasurerJustification = await api('POST', '/governance/justifications', {
    token: admin,
    body: {
      meetingId,
      memberId: TREASURER_ID,
      explanation: 'El tesorero no pudo asistir por viaje institucional acreditado.',
    },
  })
  check(
    'admin presenta justificación para el tesorero -> 201 pending',
    treasurerJustification.status === 201 &&
      treasurerJustification.body?.data?.status === 'pending' &&
      treasurerJustification.body?.data?.memberId === TREASURER_ID,
    treasurerJustification.body?.data,
  )
  const treasurerJustificationId = treasurerJustification.body?.data?.id

  // ------------------------------- Multas ---------------------------------
  // Se generan antes de revisar las justificaciones: la multa al ausente existe
  // y luego la aprobación de la justificación la exonera.
  const generateFirst = await api(
    'POST',
    `/governance/meetings/${meetingId}/fines/generate`,
    { token: admin, body: { includeLate: false } },
  )
  check(
    'generar multas -> 2 multas pendientes de aprobación',
    generateFirst.status === 200 &&
      generateFirst.body?.meta?.generated === 2 &&
      generateFirst.body?.data?.every((fine) => fine.status === 'pending_approval'),
    generateFirst.body?.meta,
  )

  const generateSecond = await api(
    'POST',
    `/governance/meetings/${meetingId}/fines/generate`,
    { token: admin, body: { includeLate: false } },
  )
  check(
    'generar multas de nuevo -> 0 nuevas (idempotente por reunión/socio)',
    generateSecond.status === 200 && generateSecond.body?.meta?.generated === 0,
    generateSecond.body?.meta,
  )

  const rejectJustification = await api(
    'POST',
    `/governance/justifications/${socioJustificationId}/review`,
    {
      token: admin,
      body: { decision: 'reject', note: 'No se adjuntó respaldo suficiente.' },
    },
  )
  check(
    'revisión rechazada -> 200 rejected sin exonerar multa',
    rejectJustification.status === 200 &&
      rejectJustification.body?.data?.justification?.status === 'rejected' &&
      rejectJustification.body?.data?.waivedFineId === null &&
      rejectJustification.body?.data?.attendance?.status === 'absent',
    rejectJustification.body?.data,
  )

  const approveJustification = await api(
    'POST',
    `/governance/justifications/${treasurerJustificationId}/review`,
    {
      token: admin,
      body: { decision: 'approve', note: 'Viaje institucional acreditado.' },
    },
  )
  check(
    'revisión aprobada -> 200 justified y multa exonerada',
    approveJustification.status === 200 &&
      approveJustification.body?.data?.justification?.status === 'approved' &&
      approveJustification.body?.data?.attendance?.status === 'justified' &&
      Boolean(approveJustification.body?.data?.waivedFineId),
    approveJustification.body?.data,
  )

  // ------------------------------- Multas ---------------------------------
  const finesAdmin = await api('GET', `/fines?meetingId=${meetingId}&limit=100`, {
    token: admin,
  })
  check(
    'GET /fines por reunión -> 2 multas',
    finesAdmin.status === 200 && finesAdmin.body?.data?.length === 2,
    finesAdmin.body?.meta,
  )

  const finesSocio = await api('GET', '/fines?limit=100', { token: socio })
  check(
    'GET /fines del socio -> solo multas propias',
    finesSocio.status === 200 &&
      finesSocio.body?.data?.length === 1 &&
      finesSocio.body?.data?.every((fine) => fine.memberId === SOCIO_ID),
    finesSocio.body?.data,
  )

  const socioFineId = await findFineId(admin, meetingId, SOCIO_ID)
  const treasurerFineId = await findFineId(admin, meetingId, TREASURER_ID)

  const treasurerFineAfterApproval = await api('GET', `/fines/${treasurerFineId}`, {
    token: admin,
  })
  check(
    'multa del tesorero queda waived tras aprobar justificación',
    treasurerFineAfterApproval.status === 200 &&
      treasurerFineAfterApproval.body?.data?.status === 'waived' &&
      treasurerFineAfterApproval.body?.data?.pendingAmount === '5.00',
    treasurerFineAfterApproval.body?.data,
  )

  const foreignFine = await api('GET', `/fines/${treasurerFineId}`, { token: socio })
  check(
    'socio consultando multa ajena -> 403',
    foreignFine.status === 403,
    foreignFine.body,
  )

  const ownFine = await api('GET', `/fines/${socioFineId}`, { token: socio })
  check(
    'socio consultando multa propia -> 200',
    ownFine.status === 200 && ownFine.body?.data?.id === socioFineId,
    ownFine.status,
  )

  const approveFine = await api('POST', `/fines/${socioFineId}/approve`, {
    token: admin,
    body: { note: 'Aprobada para prueba de pago' },
  })
  check(
    'POST /fines/:id/approve -> 200 approved',
    approveFine.status === 200 && approveFine.body?.data?.status === 'approved',
    approveFine.body?.data,
  )

  // ---------------------------- Pago de multa -----------------------------
  const payment = await api('POST', `/fines/${socioFineId}/pay`, {
    token: treasurer,
    headers: { 'Idempotency-Key': IDEMPOTENCY_KEY },
    body: { amount: '5.00', method: 'cash', paidAt: todayIso() },
  })
  check(
    'POST /fines/:id/pay -> 201 con asiento cuadrado y fondo fine',
    payment.status === 201 &&
      payment.body?.accounting?.fundCode === 'fine' &&
      payment.body?.accounting?.ledgerBalanced === true &&
      payment.body?.accounting?.debits === '5.00' &&
      payment.body?.accounting?.credits === '5.00' &&
      payment.body?.accounting?.cashAfter === '5.00',
    payment.body?.accounting,
  )
  const receiptId = payment.body?.accounting?.receiptId
  const journalEntryId = payment.body?.accounting?.journalEntryId

  const finePaid = await api('GET', `/fines/${socioFineId}`, { token: admin })
  check(
    'multa pagada -> status paid, paidAmount 5.00 y un comprobante',
    finePaid.status === 200 &&
      finePaid.body?.data?.status === 'paid' &&
      finePaid.body?.data?.paidAmount === '5.00' &&
      finePaid.body?.data?.pendingAmount === '0.00' &&
      finePaid.body?.data?.payments?.length === 1,
    finePaid.body?.data,
  )

  const journalRows = await client.query(
    `SELECT
       COALESCE(SUM(line.debit), 0)::text AS debits,
       COALESCE(SUM(line.credit), 0)::text AS credits,
       count(*)::int AS lines,
       count(*) FILTER (WHERE account.code = 'FINE-CASH' AND line.debit = 5.00)::int AS cash_debits,
       count(*) FILTER (WHERE account.code = 'FINE-INCOME' AND line.credit = 5.00)::int AS income_credits
     FROM finance.journal_lines line
     INNER JOIN finance.ledger_accounts account ON account.id = line.account_id
    WHERE line.journal_entry_id = $1`,
    [journalEntryId],
  )
  const journal = journalRows.rows[0]
  check(
    'libro mayor cuadrado: débito FINE-CASH / crédito FINE-INCOME',
    journal.debits === '5.00' &&
      journal.credits === '5.00' &&
      journal.lines === 2 &&
      journal.cash_debits === 1 &&
      journal.income_credits === 1,
    journal,
  )

  const allocationRows = await client.query(
    `SELECT allocation.applied_amount::text, allocation.penalty_component::text,
            receipt.receipt_number, receipt.payment_kind, receipt.status
       FROM finance.payment_allocations allocation
       INNER JOIN finance.payment_receipts receipt ON receipt.id = allocation.receipt_id
      WHERE allocation.fine_id = $1 AND allocation.receipt_id = $2`,
    [socioFineId, receiptId],
  )
  check(
    'comprobante e imputación de multa creados',
    allocationRows.rowCount === 1 &&
      allocationRows.rows[0].applied_amount === '5.00' &&
      allocationRows.rows[0].penalty_component === '5.00' &&
      allocationRows.rows[0].payment_kind === 'fine_payment' &&
      allocationRows.rows[0].status === 'confirmed',
    allocationRows.rows[0],
  )

  const replay = await api('POST', `/fines/${socioFineId}/pay`, {
    token: treasurer,
    headers: { 'Idempotency-Key': IDEMPOTENCY_KEY },
    body: { amount: '5.00', method: 'cash', paidAt: todayIso() },
  })
  check(
    'replay idempotente -> 200 sin duplicar pago',
    replay.status === 200 &&
      replay.body?.idempotentReplay === true &&
      replay.body?.accounting === null,
    { status: replay.status, body: replay.body },
  )

  const receiptCount = (
    await client.query('SELECT count(*)::int AS n FROM finance.payment_receipts WHERE id = $1', [
      receiptId,
    ])
  ).rows[0].n
  const allocationCount = (
    await client.query('SELECT count(*)::int AS n FROM finance.payment_allocations WHERE fine_id = $1', [
      socioFineId,
    ])
  ).rows[0].n
  const journalCount = (
    await client.query('SELECT count(*)::int AS n FROM finance.journal_entries WHERE id = $1', [
      journalEntryId,
    ])
  ).rows[0].n
  check(
    'idempotencia: 1 comprobante, 1 imputación y 1 asiento',
    receiptCount === 1 && allocationCount === 1 && journalCount === 1,
    { receiptCount, allocationCount, journalCount },
  )

  const payAgain = await api('POST', `/fines/${socioFineId}/pay`, {
    token: treasurer,
    headers: { 'Idempotency-Key': `${IDEMPOTENCY_KEY}-2` },
    body: { amount: '1.00', method: 'cash', paidAt: todayIso() },
  })
  check('pagar multa ya pagada -> 409', payAgain.status === 409, payAgain.body?.code)

  // ---------------------------- Cierre de reunión --------------------------
  const close = await api('POST', `/governance/meetings/${meetingId}/close`, {
    token: admin,
    body: {
      minutes: 'Minuta de la asamblea E2E con acuerdos de prueba.',
      agreements: [
        {
          title: 'Revisar política de multas',
          detail: 'Acuerdo temporal de la prueba.',
          responsibleMemberId: SOCIO_ID,
          dueOn: todayIso(),
          status: 'pending',
        },
      ],
      minutesPublic: true,
      generateFines: true,
    },
  })
  check(
    'POST /governance/meetings/:id/close -> 200 completed con minuta y sin duplicar multas',
    close.status === 200 &&
      close.body?.data?.status === 'completed' &&
      close.body?.data?.minutes?.text?.includes('Minuta') &&
      close.body?.data?.agreements?.length === 1 &&
      close.body?.generatedFines === 0,
    { status: close.body?.data?.status, generatedFines: close.body?.generatedFines },
  )

  const closeAgain = await api('POST', `/governance/meetings/${meetingId}/close`, {
    token: admin,
    body: { minutes: 'Segundo cierre', agreements: [], generateFines: false },
  })
  check('cerrar dos veces -> 409', closeAgain.status === 409, closeAgain.body?.code)

  const meetingAfter = await api('GET', `/governance/meetings/${meetingId}`, { token: admin })
  const treasurerInvitee = meetingAfter.body?.data?.invitees?.find(
    (invitee) => invitee.memberId === TREASURER_ID,
  )
  const socioInvitee = meetingAfter.body?.data?.invitees?.find(
    (invitee) => invitee.memberId === SOCIO_ID,
  )
  check(
    'detalle final: tesorero justificado y socio con multa pagada',
    meetingAfter.status === 200 &&
      treasurerInvitee?.attendance?.status === 'justified' &&
      treasurerInvitee?.fine?.status === 'waived' &&
      socioInvitee?.attendance?.status === 'absent' &&
      socioInvitee?.fine?.status === 'paid',
    {
      treasurer: treasurerInvitee?.attendance?.status,
      treasurerFine: treasurerInvitee?.fine?.status,
      socio: socioInvitee?.attendance?.status,
      socioFine: socioInvitee?.fine?.status,
    },
  )

  // ------------------------------- Auditoría ------------------------------
  const auditRows = await client.query(
    `SELECT event_type, count(*)::int AS n
       FROM audit.audit_events
      WHERE occurred_at >= $1 AND outcome = 'success'
      GROUP BY event_type`,
    [START],
  )
  const auditMap = Object.fromEntries(auditRows.rows.map((row) => [row.event_type, row.n]))
  const requiredAudit = [
    'governance.activity_created',
    'governance.activity_updated',
    'governance.activity_status_changed',
    'governance.fine_rules_updated',
    'governance.meeting_created',
    'governance.meeting_updated',
    'governance.meeting_published',
    'governance.meeting_response_recorded',
    'governance.attendance_recorded',
    'governance.justification_submitted',
    'governance.justification_rejected',
    'governance.justification_approved',
    'governance.fines_generated',
    'governance.fine_approved',
    'governance.fine_paid',
    'governance.meeting_closed',
  ]
  check(
    'auditoría completa de operaciones de gobernanza',
    requiredAudit.every((eventType) => (auditMap[eventType] ?? 0) >= 1),
    auditMap,
  )

  const cashAfter = await fineCashBalance()
  check(
    'caja del fondo fine aumentó en 5.00',
    cashAfter === '5.00',
    { cashBaseline, cashAfter },
  )

  return { baseline, cashBaseline, auditMap }
}

main()
  .then(async (summary) => {
    await cleanup()
    const finalCounts = await counts()
    const finalCash = await fineCashBalance()
    const finalPolicies = await snapshotPolicies()

    const expectedZero = [
      'governance.activities',
      'governance.activity_assignees',
      'governance.meetings',
      'governance.meeting_invitees',
      'governance.meeting_responses',
      'governance.attendance_records',
      'governance.meeting_justifications',
      'governance.meeting_minutes',
      'governance.meeting_agreements',
      'governance.meeting_documents',
      'governance.fines',
      'finance.payment_receipts',
      'finance.payment_allocations',
      'finance.journal_entries',
      'finance.journal_lines',
      'audit.idempotency_requests',
    ]

    check(
      'restauración: tablas de gobernanza y tesorería al baseline',
      expectedZero.every((table) => finalCounts[table] === summary.baseline[table]),
      expectedZero.reduce(
        (acc, table) => ({
          ...acc,
          [table]: { before: summary.baseline[table], after: finalCounts[table] },
        }),
        {},
      ),
    )

    check(
      'restauración: política de multas original',
      JSON.stringify(finalPolicies) === JSON.stringify(originalPolicies),
      { before: originalPolicies, after: finalPolicies },
    )

    check(
      'restauración: auditoría, sesiones e intentos al baseline',
      finalCounts['audit.audit_events'] === summary.baseline['audit.audit_events'] &&
        finalCounts['auth.sessions'] === summary.baseline['auth.sessions'] &&
        finalCounts['auth.login_attempts'] === summary.baseline['auth.login_attempts'],
      {
        audit: {
          before: summary.baseline['audit.audit_events'],
          after: finalCounts['audit.audit_events'],
        },
        sessions: {
          before: summary.baseline['auth.sessions'],
          after: finalCounts['auth.sessions'],
        },
        attempts: {
          before: summary.baseline['auth.login_attempts'],
          after: finalCounts['auth.login_attempts'],
        },
      },
    )

    check('restauración: caja del fondo fine al baseline', finalCash === summary.cashBaseline, {
      before: summary.cashBaseline,
      after: finalCash,
    })

    console.log(
      '\nSUMMARY',
      JSON.stringify(
        {
          checks: checks.length,
          passed: checks.filter((item) => item.ok).length,
          failures,
          finalCounts,
          finalCash,
          audit: summary.auditMap,
        },
        null,
        2,
      ),
    )

    await client.end()
    process.exit(failures === 0 ? 0 : 1)
  })
  .catch(async (error) => {
    console.error('E2E ERROR', error)
    try {
      await cleanup()
      console.error('Limpieza de emergencia ejecutada.')
    } catch (cleanupError) {
      console.error('CLEANUP ERROR', cleanupError)
    }
    try {
      await client.end()
    } catch {}
    process.exit(1)
  })
