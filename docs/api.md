# ASOCIA API — Referencia de endpoints

Versión: `0.1.0` · Base URL local: `http://127.0.0.1:4100/api/v1`

La API usa PostgreSQL `app_dev` (`100.124.145.29:5432`) y TypeORM con
`synchronize:false`. La identidad se persiste en `auth.*`, el padrón en `core.*` y la
auditoría en `audit.audit_events`.

## Convenciones

- Errores: `application/problem+json` con `type`, `title`, `status`, `detail`, `code`,
  `errors[]`, `traceId` y `message` (alias de `detail` que consume el frontend).
- Autenticación: header `Authorization: Bearer <accessToken>`.
- Operaciones financieras sensibles aceptan `Idempotency-Key` (obligatorio en el
  contrato objetivo; opcional durante la transición).
- Toda respuesta lleva `X-Request-Id`.
- Fechas de eventos en ISO-8601 UTC; fechas de negocio en `YYYY-MM-DD`.
- Dinero en PostgreSQL `numeric`; la API lo expone como string decimal.

## Health

### `GET /api/v1/health`
Liveness probe. Sin dependencias.

```json
{ "status": "ok", "service": "asocia-api", "timestamp": "…", "uptimeSeconds": 12 }
```

### `GET /api/v1/health/ready`
Readiness probe. Ejecuta `SELECT 1` contra PostgreSQL; devuelve `503` si falla.

```json
{ "status": "ready", "database": "up", "timestamp": "…" }
```

## Auth

### `POST /api/v1/auth/register`
Crea, dentro de una transacción:

- `core.persons` y `core.person_contacts` (correo cifrado + HMAC).
- `core.members` con código `AS-###`.
- `auth.users`, `auth.password_credentials` y `auth.user_role_assignments`.
- Rol inicial `member`.

Cuerpo:

```json
{ "name": "María López", "email": "socio@asocia.demo.ec", "password": "Asocia2026" }
```

Reglas (zod): nombre **2–160** caracteres; correo válido y normalizado a minúsculas;
contraseña 8–72 con al menos una letra y un número.

Respuesta `201`:

```json
{
  "accessToken": "eyJ…",
  "tokenType": "Bearer",
  "expiresIn": 900,
  "user": {
    "id": "uuid",
    "name": "María López",
    "email": "socio@asocia.demo.ec",
    "roles": ["member"],
    "permissions": ["member.own", "savings.read", "loans.apply", "insurance.read", "meetings.respond"],
    "status": "active",
    "createdAt": "2026-11-20T…Z",
    "associationId": "uuid"
  },
  "traceId": "uuid"
}
```

Errores: `409 EMAIL_ALREADY_REGISTERED`, `422 VALIDATION_ERROR`, `429 RATE_LIMIT_EXCEEDED`.

### `POST /api/v1/auth/login`
Valida contra `auth.password_credentials` (bcrypt), actualiza `last_login_at`, registra
`auth.login_attempts` y crea una fila en `auth.sessions`. Escribe `auth.login` en
`audit.audit_events`.

- Tras 5 intentos fallidos (configurable en `auth.security_policies`), la cuenta queda
  bloqueada 15 minutos.
- Los fallos responden `401 INVALID_CREDENTIALS` sin revelar si el correo existe.
- Además del `accessToken`, emite un `refreshToken` opaco de 30 días en
  `auth.refresh_tokens` (hash HMAC, nunca el valor en claro) y su `refreshExpiresIn`.
  La respuesta mantiene la forma que consume el frontend (`accessToken`, `user`) y añade
  los campos nuevos sin romperla.

Cuerpo: `{ "email": "admin@asocia.local", "password": "Admin1234" }` → `200` con el
mismo objeto de sesión.

### `POST /api/v1/auth/refresh`
Cuerpo: `{ "refreshToken": "…" }`. Implementa **rotación estricta**:

1. Busca el token por HMAC. Si no existe → `401 INVALID_REFRESH_TOKEN`.
2. Si está `active`, lo marca `rotated`, emite uno nuevo de la misma `family_id` y
   devuelve un nuevo `accessToken` y `refreshToken`.
3. Si ya estaba `rotated`, `revoked`, `reused` o `expired` → marca el token como
   `reused`, revoca **toda la familia** (`auth.refresh_tokens`) y la sesión, y responde
   `401 SESSION_REVOKED`. El `accessToken` asociado también deja de ser aceptado.

Auditoría: `auth.token_refreshed` y `auth.refresh_token_reuse_detected`.

### `POST /api/v1/auth/forgot-password`
Cuerpo: `{ "email": "…" }`. Responde siempre **`204`** para no revelar si la cuenta
existe. Registra `auth.password_reset_requested` en auditoría y crea un desafío de un
solo uso en `auth.recovery_challenges` (`purpose = password_reset`, 15 minutos, máximo
5 intentos). Un nuevo `forgot-password` invalida el desafío anterior.

En `NODE_ENV !== production` la respuesta incluye el header
`X-Password-Reset-Token: <challengeId>.<secreto>` para pruebas automatizadas. En
producción el token debe entregarse por un canal externo (correo) y **no** exponerse en
la respuesta HTTP. El header se publica por CORS para el Portal del Socio en desarrollo.

### `POST /api/v1/auth/reset-password`
Cuerpo: `{ "token": "<challengeId>.<secreto>", "password": "NuevaClave2026" }`.
Valida el token temporal, actualiza el hash bcrypt y revoca **todas** las sesiones y
refresh tokens del usuario. Responde `204`.

Errores: `422 INVALID_RESET_TOKEN`, `RESET_TOKEN_EXPIRED`, `RESET_TOKEN_USED`,
`RESET_TOKEN_LOCKED`; `400 PASSWORD_LOGIN_DISABLED`.

### `POST /api/v1/auth/change-password`
Requiere token. Cuerpo: `{ "currentPassword": "…", "newPassword": "…" }`.

- Valida la contraseña actual con bcrypt (`422 INVALID_CURRENT_PASSWORD` si falla).
- Rechaza reutilizar la misma contraseña (`422 PASSWORD_UNCHANGED`).
- Actualiza `auth.password_credentials` y `auth.users.credentials_changed_at`.
- Revoca las **demás** sesiones activas y sus refresh tokens; la sesión actual continúa
  válida. Devuelve `200` con `{ changed: true, revokedOtherSessions }`.
- Audita `auth.password_changed` o `auth.password_change_failed`.

MFA y passkeys (`auth.mfa_factors`, `auth.passkey_credentials`) permanecen como
capacidades opcionales del esquema: no bloquean login, refresh ni recuperación mientras
no se configure un factor obligatorio.

### `GET /api/v1/auth/me`
Requiere `Authorization: Bearer …`. Devuelve el usuario con roles y permisos efectivos
resueltos en servidor (no se confía en el cliente):

```json
{
  "user": {
    "id": "uuid",
    "name": "Administrador ASOCIA",
    "email": "admin@asocia.local",
    "roles": ["admin"],
    "permissions": ["members.manage", "governance.read", "reports.view", "loans.read", "loans.policy"],
    "status": "active",
    "createdAt": "…",
    "associationId": "uuid"
  },
  "traceId": "uuid"
}
```

### `POST /api/v1/auth/logout`
Requiere token. Marca la sesión (`auth.sessions.status = 'revoked'`), revoca sus refresh
tokens y devuelve `204`. `authenticateJwt` valida la sesión en cada petición, por lo que
el mismo token deja de ser aceptado de inmediato:

```json
{
  "status": 401,
  "code": "SESSION_REVOKED",
  "detail": "La sesión ya no está activa."
}
```

### Cuentas del seed

| Correo | Contraseña | Rol |
|---|---|---|
| `admin@asocia.local` | `Admin1234` | `admin` |
| `socio@asocia.demo.ec` | `Asocia2026` | `member` |
| `tesorero@asocia.local` | `Asocia2026` | `treasurer` |

## Autorización (RBAC)

Los permisos efectivos se cargan desde `auth.user_role_assignments` → `auth.roles` →
`auth.role_permissions` → `auth.permissions`, filtrados por la asociación del token.
El rol `admin` es comodín y pasa cualquier verificación.

### `GET /api/v1/admin/access-check`
Requiere `treasury.read`. Devuelve roles, permisos efectivos, `isAdmin` y `associationId`.
Se usa como diagnóstico: el admin pasa por comodín aunque el permiso no esté asignado
explícitamente en la tabla.

### `GET /api/v1/admin/members/:memberId/access-check`
Permite el acceso si el socio autenticado es dueño del `memberId` o si tiene
`members.manage` (o es `admin`). El vínculo se resuelve con
`auth.users.person_id` → `core.members.person_id`.

Respuesta de rechazo:

```json
{
  "status": 403,
  "code": "FORBIDDEN",
  "detail": "No tienes permiso para realizar esta acción.",
  "message": "No tienes permiso para realizar esta acción.",
  "traceId": "…"
}
```

## Organización y configuración

### `GET /api/v1/organizations/current`
Requiere token. Devuelve la organización de la sesión (`core.associations`). La
asociación se toma del token (`aid`) y del contexto RBAC; **nunca** del body/query.

```json
{
  "data": {
    "id": "ca9a44f5-…",
    "code": "ASOCIA",
    "legalName": "Asociación de Ahorro y Crédito ASOCIA",
    "displayName": "ASOCIA",
    "timezone": "America/Guayaquil",
    "currency": "USD",
    "status": "active",
    "createdAt": "2026-11-22T17:42:46.168Z"
  },
  "traceId": "…"
}
```

### `PATCH /api/v1/organizations/current`
Requiere `members.manage` (el rol `admin` pasa por comodín). Acepta `legalName`,
`displayName`, `timezone` (IANA), `currency` (ISO 4217) y `reason` opcional.
Registra `organization.updated` en `audit.audit_events` con snapshots antes/después.

### `GET /api/v1/organizations/current/settings`
Requiere token. Compone la configuración desde las tablas reales:

| Sección | Tabla | Campos |
|---|---|---|
| `contribution` | `savings.contribution_plans` | monto, día de cobro, gracia, vigencia, reembolsable |
| `fines` | `governance.fine_policies` | habilitado, monto, tipos obligatorios, días de justificación, aprobación |
| `security` | `auth.security_policies` | TTL del JWT, refresh, intentos fallidos, bloqueo, step-up, passkeys |

Una sección `null` significa que aún no existe configuración activa. La respuesta
incluye `defaults` con valores sugeridos para que el cliente pueda mostrar el
formulario sin inventar reglas.

### `PATCH /api/v1/organizations/current/settings`
Requiere `members.manage` o `savings.collect` (Tesorero). Acepta actualizaciones
parciales de `timezone`, `currency`, `contribution`, `fines` y `security`.
- Si no existe plan de aportación activo, crea uno `STANDARD` con los valores enviados.
- Si no existe política de multas activa, crea la versión inicial.
- Crea/actualiza `auth.security_policies` para la asociación.
- Todo ocurre en una transacción y se audita como `organization.settings_updated`.

```json
{
  "contribution": { "amount": "25.00", "dueDay": 1, "graceDays": 5, "refundable": true },
  "fines": { "enabled": false, "amount": "5.00", "mandatoryMeetingTypes": ["assembly"] },
  "security": { "maxFailedLoginAttempts": 5, "lockoutMinutes": 15 },
  "reason": "Configuración inicial"
}
```

## Roles y permisos

### `GET /api/v1/roles`
Requiere `members.manage`. Devuelve los **10 roles** con sus permisos y el número de
usuarios activos asignados en la organización.

```json
{
  "data": [
    {
      "id": "41f355b3-…",
      "code": "admin",
      "displayName": "Administrador",
      "description": "Administración general de la asociación.",
      "isSystem": true,
      "permissions": ["governance.read", "loans.policy", "loans.read", "members.manage", "reports.view"],
      "assignedUsers": 1
    }
  ],
  "traceId": "…"
}
```

### `GET /api/v1/permissions`
Requiere `members.manage`. Devuelve el catálogo de **28 permisos** de
`auth.permissions` ordenado por código.

### `GET /api/v1/members/:memberId/roles`
Requiere `members.manage`. Resuelve el usuario del socio
(`auth.users.person_id` → `core.members.person_id`) y devuelve sus roles activos y
permisos efectivos. Responde `404 MEMBER_NOT_FOUND` / `MEMBER_USER_NOT_FOUND`.

### `PUT /api/v1/members/:memberId/roles`
Requiere `members.manage`. Reemplaza los roles activos dentro de una transacción.
Payload: exactamente uno de `roleCodes` o `roleIds`, más `reason` opcional.

```json
{ "roleCodes": ["treasurer"], "reason": "Cambio de tesorero" }
```

Reglas:
- Los roles desconocidos responden `422 UNKNOWN_ROLE`.
- Solo un `admin` puede otorgar o retirar el rol `admin` (`403 ADMIN_ROLE_REQUIRED`).
- No se puede retirar el rol `admin` al último administrador (`409 LAST_ADMIN_ROLE`).
- Revoca asignaciones anteriores (`revoked_at`) y crea las nuevas; audita
  `auth.member_roles_updated` con los roles antes/después.

## Socios y membresía

El padrón vive en `core.members` y se apoya en `core.persons` y
`core.person_contacts`. La identificación y los contactos se guardan cifrados con
AES-256-GCM y se indexan con HMAC-SHA256 para búsquedas ciegas. Las rutas de este
módulo conviven con las de roles (`/api/v1/members/:memberId/roles`).

### `GET /api/v1/members`
Requiere `members.manage`. Listado paginado y filtrado del padrón.

| Query | Valores | Descripción |
|---|---|---|
| `page` | entero ≥ 1 (default 1) | Página |
| `limit` | 1–100 (default 20) | Tamaño de página |
| `status` | `active`, `warning`, `suspended`, `withdrawn`, `deceased` | Estado de membresía |
| `search` | texto ≤ 160 | Nombre, código `AS-###`, identificación, correo o teléfono |
| `sort` | `joinedOn`, `name`, `memberCode`, `status` o `createdAt` + `:asc`/`:desc` | Orden |

```json
{
  "data": [
    {
      "id": "0f9b9523-…",
      "memberCode": "AS-002",
      "name": "Socio Demostración",
      "givenNames": "Socio",
      "familyNames": "Demostración",
      "status": "active",
      "joinedOn": "2026-11-22",
      "statusSince": "2026-11-22T17:43:43.431Z",
      "endedOn": null,
      "identityType": null,
      "identityLast4": null,
      "primaryEmail": "socio@asocia.demo.ec",
      "primaryPhone": null,
      "version": 1,
      "createdAt": "…",
      "updatedAt": "…"
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 3, "totalPages": 1 },
  "traceId": "…"
}
```

La búsqueda por identificación, correo o teléfono compara contra los HMAC, nunca
contra texto plano. Un socio sin `members.manage` recibe `403 FORBIDDEN`.

### `GET /api/v1/members/me`
Requiere `member.own` o `members.manage`. Devuelve la ficha del socio vinculado a
`auth.users.person_id` → `core.members.person_id`. Si el usuario no tiene socio,
responde `404 MEMBER_NOT_FOUND`.

### `GET /api/v1/members/:memberId`
Permite el acceso al propio socio o a quien tenga `members.manage`. Devuelve:

- `member`: código, estado, fechas, versión y asociación.
- `person`: nombres, nacimiento, tipo de identificación y número descifrado.
- `contacts`: contactos descifrados (correo, teléfono, móvil, dirección u otro).
- `membership`: antigüedad en meses, faltas contabilizadas y último cambio de estado.
- `financial`: ahorro (cuentas, saldo, obligaciones), crédito (cartera y mora) y seguro.
- `statusHistory`: eventos de `core.member_status_events` con motivo, fecha efectiva,
  nota y usuario responsable.
- `documents`: metadatos de `core.member_documents` + `documents.files`.
- `user`: usuario del sistema vinculado, si existe.

```json
{
  "data": {
    "member": { "id": "…", "memberCode": "AS-002", "status": "active", "version": 1 },
    "person": {
      "id": "…",
      "name": "Socio Demostración",
      "birthDate": null,
      "identityType": "cedula",
      "identityNumber": "0923456789",
      "identityLast4": "6789"
    },
    "contacts": [
      { "kind": "email", "value": "socio@asocia.demo.ec", "isPrimary": true }
    ],
    "membership": { "monthsAsMember": 0, "missedContributions": 0, "statusHistoryCount": 1 },
    "financial": {
      "savings": { "accounts": 0, "balance": "0.00", "pendingDues": 0, "overdueDues": 0 },
      "loans": { "total": 0, "active": 0, "overdue": 0, "totalOutstanding": "0.00" },
      "insurance": { "totalCoverages": 0, "activeCoverages": 0 }
    },
    "statusHistory": [],
    "documents": [],
    "user": { "id": "…", "username": "socio", "email": "socio@asocia.demo.ec", "status": "active" }
  },
  "traceId": "…"
}
```

Un socio que consulta el `memberId` de otro recibe `403 FORBIDDEN`. El `memberId`
debe ser UUID; en caso contrario responde `422 VALIDATION_ERROR`.

### `POST /api/v1/members`
Requiere `members.manage`. Crea el socio dentro de una transacción:

1. Resuelve la persona por `personId`, por identificación (HMAC) o por correo; si
   no existe, la crea.
2. Cifra identificación y contactos; calcula sus HMAC de búsqueda.
3. Genera un código único `AS-###` con bloqueo de la asociación.
4. Crea `core.members` con el estado inicial (por defecto `active`).
5. Registra el primer evento en `core.member_status_events`.
6. Audita `member.created` en `audit.audit_events`.

```json
{
  "givenNames": "María Fernanda",
  "familyNames": "López",
  "email": "maria.lopez@ejemplo.ec",
  "phone": "+593 99 123 4567",
  "address": "Av. Principal 123",
  "identityType": "cedula",
  "identityNumber": "0923456789",
  "birthDate": "1990-05-15",
  "joinedOn": "2026-11-22",
  "status": "active",
  "reason": "Alta aprobada por secretaría",
  "note": "Documentación verificada"
}
```

También acepta `personId` para vincular una persona sin membresías y `contacts[]`
para registrar contactos adicionales:

```json
{
  "personId": "uuid-de-persona",
  "contacts": [{ "kind": "mobile", "value": "+593 98 000 1111", "isPrimary": true }]
}
```

Respuesta `201` con la ficha completa. Errores relevantes:

- `409 IDENTITY_ALREADY_REGISTERED`: la identificación ya pertenece a otra persona.
- `409 EMAIL_ALREADY_REGISTERED`: el correo ya pertenece a un socio de la asociación.
- `409 PERSON_ALREADY_MEMBER`: la persona ya es socia de esta organización.
- `409 PERSON_BELONGS_TO_OTHER_ASSOCIATION`: la persona pertenece a otra asociación.
- `404 PERSON_NOT_FOUND`: el `personId` no existe.
- `422 VALIDATION_ERROR`: faltan nombres, formato inválido o estado desconocido.

### `PATCH /api/v1/members/:memberId`
Requiere `members.manage`. Actualiza la persona y sus contactos; no permite editar
saldos, contadores, `memberCode` ni el estado. Acepta `version` para concurrencia
optimista (`409 VERSION_CONFLICT`). Cada operación incrementa la versión del socio
y audita `member.updated` con snapshots antes/después sin PII en claro.

```json
{
  "givenNames": "María Fernanda",
  "familyNames": "López Vera",
  "email": "maria.lopez@ejemplo.ec",
  "phone": "+593 98 555 4444",
  "address": "Calle Nueva 456",
  "birthDate": "1990-05-15",
  "version": 2,
  "reason": "Actualización de contacto"
}
```

### `PATCH /api/v1/members/:memberId/status`
Requiere `members.manage`. Cambia el estado de membresía de forma controlada:

- Valida la transición y exige `reason` (3–180 caracteres).
- Registra el evento en `core.member_status_events` con `from_status`, `to_status`,
  motivo, fecha efectiva, nota, faltas al momento de la decisión y `decided_by`.
- Actualiza `status`, `status_since` y `ended_on` en `core.members`.
- Audita `member.status_changed` en `audit.audit_events`.

```json
{
  "status": "warning",
  "reason": "Dos aportaciones pendientes",
  "effectiveOn": "2026-11-22",
  "note": "Se notificó al socio",
  "contributionMissesAtDecision": 2,
  "version": 3
}
```

Transiciones permitidas:

| Desde | Hacia |
|---|---|
| `active` | `warning`, `suspended`, `withdrawn`, `deceased` |
| `warning` | `active`, `suspended`, `withdrawn`, `deceased` |
| `suspended` | `active`, `warning`, `withdrawn`, `deceased` |
| `withdrawn` | `active` (reingreso) |
| `deceased` | ninguna (terminal) |

Respuesta `200`:

```json
{
  "data": {
    "memberId": "…",
    "memberCode": "AS-004",
    "previousStatus": "active",
    "status": "warning",
    "statusSince": "2026-11-22T00:00:00.000Z",
    "endedOn": null,
    "effectiveOn": "2026-11-22",
    "statusEvent": {
      "id": "…",
      "fromStatus": "active",
      "toStatus": "warning",
      "reason": "Dos aportaciones pendientes",
      "note": "Se notificó al socio",
      "contributionMissesAtDecision": 2,
      "decidedBy": "uuid-del-usuario",
      "recordedAt": "2026-11-22T…Z"
    }
  },
  "traceId": "…"
}
```

Errores: `409 MEMBER_STATUS_UNCHANGED`, `409 VERSION_CONFLICT` y
`422 INVALID_STATUS_TRANSITION`.

## Dashboard

### `GET /api/v1/dashboard/summary?period=YYYY-MM`
Requiere un perfil administrativo con alcance (`members.manage`, `treasury.read`,
`reports.view`, `loans.read`, `governance.read`, `savings.collect`,
`insurance.collect` o `fines.collect`). El rol `admin` pasa por comodín. Un socio
con solo permisos `*.read`/`member.own` recibe `403 FORBIDDEN`.

`period` es opcional; por defecto usa el mes actual. Formato inválido → `422
INVALID_PERIOD`.

Consulta datos reales de `app_dev`:

| Bloque | Fuente | Contenido |
|---|---|---|
| `members` | `core.members` | total, activos, advertencia, suspendidos, retirados, fallecidos, nuevos del período |
| `savings` | `savings.contribution_dues`, `savings.savings_entries` | esperado, cobrado, pendiente, obligaciones y saldo de caja de ahorro |
| `funds` | `finance.funds`, `finance.journal_entries/lines` | saldo por fondo según asientos `posted` y total |
| `credit` | `credit.loans`, `credit.loan_applications`, `credit.loan_installments` | cartera, mora, capital/interés pendiente, solicitudes y cuotas vencidas |
| `insurance` | `insurance.program(s)/member_coverages/benefit_claims` | programas activos, coberturas y reclamos por estado |
| `alerts` | agregados anteriores | aportaciones pendientes, socios en advertencia, mora, cuotas vencidas y reclamos abiertos |
| `recentActivity` | `audit.audit_events` + `governance.activities` | últimos eventos y actividades ordenados por fecha |

```json
{
  "data": {
    "period": "2026-11",
    "generatedAt": "2026-11-22T21:37:50.000Z",
    "organization": {
      "id": "ca9a44f5-…",
      "code": "ASOCIA",
      "displayName": "ASOCIA",
      "currency": "USD",
      "timezone": "America/Guayaquil"
    },
    "members": { "total": 3, "active": 3, "warning": 0, "newInPeriod": 0 },
    "savings": {
      "period": "2026-11",
      "expectedInPeriod": "0.00",
      "collectedInPeriod": "0.00",
      "pendingInPeriod": "0.00",
      "pendingDues": 0,
      "overdueDues": 0,
      "balance": "0.00"
    },
    "funds": { "totalBalance": "0.00", "items": [] },
    "credit": { "totalLoans": 0, "activeLoans": 0, "overdueLoans": 0, "overdueInstallments": 0 },
    "insurance": { "activeCoverages": 0, "activePrograms": 0, "claims": { "total": 0, "open": 0 } },
    "alerts": [],
    "recentActivity": [
      {
        "type": "audit",
        "id": "…",
        "title": "organization.settings_updated",
        "detail": "core.associations",
        "status": "success",
        "occurredAt": "2026-11-22T21:37:40.521Z"
      }
    ]
  },
  "traceId": "…"
}
```

## Aportaciones, fondos, tesorería y libro mayor

### Endpoints

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| `GET` | `/api/v1/funds` | `treasury.read` | Fondos, caja, cuentas contables y saldo de socios. |
| `GET` | `/api/v1/funds/:fund/movements` | `treasury.read` | Asientos del fondo con líneas y resumen de caja. |
| `GET` | `/api/v1/treasury/summary?period=YYYY-MM` | `treasury.read` | Saldo inicial, ingresos, egresos y cierre por fondo. |
| `POST` | `/api/v1/treasury/movements` | `savings.collect` + `treasury.read` | Depósitos, retiros, ingresos y egresos transaccionales. |
| `GET` | `/api/v1/ledger/entries` | `treasury.read` | Libro mayor general con filtros y líneas. |
| `GET` | `/api/v1/ledger/entries/:entryId` | `treasury.read` | Detalle de un asiento. |
| `GET` | `/api/v1/savings/obligations` | `savings.read` o `treasury.read` | Obligaciones por período; el socio solo ve las propias. |
| `GET` | `/api/v1/savings/members/:memberId` | propio o `treasury.read` | Saldo, plan, cuentas y obligaciones del socio. |
| `GET` | `/api/v1/savings/members/:memberId/statement` | propio o `treasury.read` | Extracto paginado con saldo acumulado. |
| `GET` | `/api/v1/savings/contributions/:contributionId/receipt` | propio o `treasury.read` | Comprobante de aportación en JSON. |
| `POST` | `/api/v1/savings/contributions` | `savings.collect` | Registra una aportación; acepta `Idempotency-Key`. |
| `POST` | `/api/v1/savings/contributions/:contributionId/reverse` | `savings.collect` | Revierte con asiento inverso, sin borrar. |

### Fondos y cuentas

El seed idempotente (`npm run seed`) garantiza:

- Fondos `savings`, `insurance`, `loan` y `fine` en `finance.funds`.
- Cuentas de caja (activo, saldo deudor), ingreso y egreso en
  `finance.ledger_accounts` por fondo.
- Cuenta de pasivo `SAV-MEMBER` para los ahorros de socios.
- Una caja principal por fondo en `finance.cash_accounts`.
- Plan de aportación activo `STANDARD` (USD 25) si no existe.

El **saldo de caja** de un fondo es la suma de `debit - credit` de las líneas
`posted` sobre su cuenta `*-CASH`. El **pasivo de socios** es la suma de
`savings.savings_entries.signed_amount`. Cada asiento está cuadrado
(débitos = créditos) y no se permite caja ni saldo de socio negativo.

```json
{
  "data": [
    {
      "code": "savings",
      "name": "Fondo de Ahorro",
      "cashBalance": "60.00",
      "memberBalance": "0.00",
      "movementCount": 6,
      "cashAccount": { "name": "Caja principal", "kind": "cash" },
      "accounts": [
        { "code": "SAV-CASH", "accountClass": "asset", "normalSide": "debit", "balance": "60.00" },
        { "code": "SAV-MEMBER", "accountClass": "liability", "normalSide": "credit", "balance": "0.00" }
      ]
    }
  ],
  "totals": { "funds": 4, "cashBalance": "60.00", "memberSavings": "0.00" }
}
```

### Registrar una aportación

```http
POST /api/v1/savings/contributions
Authorization: Bearer <token>
Idempotency-Key: aportacion-2026-11-AS-002-001
Content-Type: application/json

{
  "memberId": "0f9b9523-de9c-4c4c-bcfc-ed13afdb29bc",
  "period": "2026-11",
  "amount": "25.00",
  "method": "cash",
  "paidAt": "2026-11-22"
}
```

Dentro de una única transacción:

1. Bloquea asociación y fondo `savings`; valida período abierto y estado del socio.
2. Resuelve el plan activo y crea la cuenta/obligación si no existen.
3. Calcula el pendiente real; si `amount > pending` responde
   `422 CONTRIBUTION_EXCEEDS_PENDING`.
4. Crea `finance.journal_entries` + 2 líneas (débito caja, crédito ahorros de socios).
5. Crea `finance.payment_receipts`, `finance.payment_allocations` y
   `savings.savings_entries`.
6. Actualiza `savings.contribution_dues` (`partial` o `paid`) y completa la
   idempotencia en `audit.idempotency_requests`.
7. Audita `savings.contribution_recorded`.

Respuesta `201` resumida:

```json
{
  "data": {
    "id": "uuid",
    "receiptNumber": "RC-2026-000001",
    "amount": "25.00",
    "status": "confirmed",
    "journalEntry": { "entryNumber": "JE-SAVINGS-000001", "status": "posted" },
    "due": { "period": "2026-11", "paidAmount": "25.00", "status": "paid" },
    "savingsEntry": { "signedAmount": "25.00" }
  },
  "traceId": "uuid"
}
```

Reglas:

- Montos `> 0` y máximo dos decimales; período `YYYY-MM`; método en
  `cash`, `bank_transfer`, `bank_deposit`, `card`, `check`, `other`.
- Un socio `withdrawn` o `deceased` no puede aportar.
- Una obligación `waived`/`cancelled` no admite pagos (`409 DUE_NOT_PAYABLE`).
- Un período cerrado responde `409 PERIOD_CLOSED`.
- La misma `Idempotency-Key` con el mismo cuerpo devuelve `200` y el mismo
  comprobante; con otro cuerpo responde `409 IDEMPOTENCY_KEY_REUSED`.
- El reverso marca el comprobante como `reversed`, crea un asiento inverso con
  `reversal_of_id`, registra un movimiento negativo de ahorro y recalcula la
  obligación. No borra ninguna fila.

### Movimientos de tesorería

```http
POST /api/v1/treasury/movements
Authorization: Bearer <token>

{
  "fund": "savings",
  "type": "withdrawal",
  "amount": "10.00",
  "memberId": "0f9b9523-de9c-4c4c-bcfc-ed13afdb29bc",
  "description": "Retiro de ahorro",
  "occurredAt": "2026-11-22",
  "method": "cash"
}
```

| Tipo | Efecto | `memberId` |
|---|---|---|
| `deposit` | Ingreso al fondo | Opcional; en `savings` acredita al socio. |
| `withdrawal` | Egreso del fondo | Opcional; en `savings` debita al socio. |
| `income` | Ingreso administrativo (cuenta de ingreso) | No admitido. |
| `expense` | Egreso administrativo (cuenta de egreso) | No admitido. |

Validaciones: monto positivo, fondo activo, período abierto, caja suficiente
(`422 INSUFFICIENT_FUNDS`) y saldo del socio suficiente
(`422 INSUFFICIENT_MEMBER_BALANCE`). Los rechazos no crean asientos. Un
movimiento con `memberId` genera además comprobante y `savings_entries`.

### Extracto y libro mayor

- `GET /savings/members/:memberId/statement?from=&to=&page=&limit=` devuelve
  movimientos, `runningBalance`, comprobante y asiento, más
  `openingBalance`, `periodCredits`, `periodDebits` y `closingBalance`.
- Un socio con `savings.read`/`member.own` solo accede a su propio `memberId`
  (acceso ajeno `403 FORBIDDEN`); tesorería, administración y fiscalización con
  `treasury.read` acceden a cualquier socio.
- `GET /ledger/entries` admite `fund`, `from`, `to`, `sourceType`, `memberId`,
  `accountCode`, `sort=bookedOn:asc|desc`, `page` y `limit`. Devuelve asientos
  con líneas, cuenta, socio y resumen de débitos/créditos.
- `GET /funds/:fund/movements` devuelve el mismo detalle acotado a un fondo y
  el efecto neto sobre caja de cada asiento.

### Auditoría

Cada operación confirmada escribe en `audit.audit_events`:

- `savings.contribution_recorded`
- `savings.contribution_reversed`
- `treasury.movement_recorded`

## Cuentas separadas y Fondo Voluntario para Crédito

Cada socio tiene tres cuentas independientes en `savings.member_savings_accounts`:

| `account_type` | Uso | Cuenta contable |
|---|---|---|
| `contribution_certificate` | Cuota obligatoria / capital social. | `SAV-CERTIFICATE` |
| `ordinary_savings` | Ahorro ordinario retirable en el cierre anual. | `SAV-MEMBER` |
| `voluntary_credit_fund` | Capitalización voluntaria para crédito. | `LOAN-VOLUNTARY` |

Los saldos se derivan de `savings.savings_entries`; cada movimiento registra
`value_date` con la fecha exacta. Los fondos que respaldan créditos activos se
bloquean dinámicamente: primero el fondo voluntario, luego el ahorro ordinario y
por último los certificados.

La migración `1764200000000-MemberAccountsProfitDistribution` consolida las
cuentas demo que existían por plan: reasigna movimientos y obligaciones a una
cuenta canónica y cierra los duplicados sin borrar datos. La migración
`1764300000000-RepairActiveMemberSavingsAccounts` garantiza una sola cuenta
activa por socio si se aplicó la primera versión de la consolidación.

### Endpoints

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| `GET` | `/api/v1/savings/voluntary-fund` | `treasury.read` o `savings.collect` | Saldos, bloqueo y disponible por socio. |
| `POST` | `/api/v1/savings/voluntary-deposits` | `savings.collect` | Depósito voluntario con monto mínimo configurable e idempotencia. |
| `POST` | `/api/v1/savings/voluntary-withdrawals` | `savings.collect` | Retiro con control de liquidez y fondos no bloqueados. |
| `GET` | `/api/v1/savings/members/:memberId/statement?accountType=` | propio o `treasury.read` | Extracto filtrado por tipo de cuenta. |

`core.configuration.monto_minimo_fondo_voluntario` define el mínimo opcional.
Un valor `0.00` desactiva el mínimo.

### Distribución de rendimientos

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| `POST` | `/api/v1/credit/profit-distributions/preview` | `credit.profit_distribute` | Cálculo previo sin escribir. |
| `POST` | `/api/v1/credit/profit-distributions` | `credit.profit_distribute` | Distribución atómica con `Idempotency-Key`. |
| `GET` | `/api/v1/credit/profit-distributions` | `loans.read` o `treasury.read` | Historial paginado. |
| `GET` | `/api/v1/credit/profit-distributions/:batchId` | `loans.read` o `treasury.read` | Detalle, asignaciones y comprobantes. |

El cálculo usa el saldo promedio diario ponderado del fondo voluntario durante
el período (`capital × días`). El monto se reparte en centavos exactos; cada
socio recibe un comprobante `profit_distribution`. Solo se permite una
distribución por período cerrado.

## Trazabilidad de comprobantes

`finance.payment_receipts` incorpora:

- `medio_pago`: `EFECTIVO` o `TRANSFERENCIA`.
- `capital_amount`.
- `interest_amount`.
- `penalty_amount`.

El número `receipt_number` es secuencial por asociación y tiene índice único.
Los reportes `receipts`, `savings-accounts` y `profit-distributions` exponen esta
información para consulta y exportación CSV.

## Crédito y préstamos

### Endpoints

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| `GET` | `/api/v1/credit/policies` | `loans.read` / `loans.apply` / `loans.policy` | Productos y política vigente. |
| `POST` | `/api/v1/credit/policies` | `loans.policy` | Crea producto y primera versión de política. |
| `PATCH` | `/api/v1/credit/policies/:policyId` | `loans.policy` | Crea una nueva versión; cierra la anterior. |
| `PATCH` | `/api/v1/credit/policies/:policyId/status` | `loans.policy` | Activa/desactiva el producto. |
| `GET` | `/api/v1/credit/settings` | `loans.read` / `loans.apply` / `loans.policy` | Plan de aportación y parámetros vigentes. |
| `POST` | `/api/v1/credit/eligibility/evaluate` | `loans.read` / `loans.apply` / `loans.evaluate` | Elegibilidad, razones y límites del socio. |
| `GET` | `/api/v1/credit/applications` | `loans.read` / `loans.apply` | Solicitudes; el socio solo ve las propias. |
| `POST` | `/api/v1/credit/applications` | `loans.apply` / `loans.read` | Crea borrador o solicitud presentada. |
| `GET` | `/api/v1/credit/applications/:applicationId` | propio o `loans.read` | Detalle, evaluaciones, recomendaciones y decisiones. |
| `PATCH` | `/api/v1/credit/applications/:applicationId` | propio o `loans.read` | Edita un borrador con control de `version`. |
| `POST` | `/api/v1/credit/applications/:applicationId/submit` | propio o `loans.read` | Revalida elegibilidad y presenta. |
| `POST` | `/api/v1/credit/applications/:applicationId/request-documents` | `loans.request-documents` | Solicita documentación adicional. |
| `POST` | `/api/v1/credit/applications/:applicationId/evaluate` | `loans.evaluate` | Recalcula y guarda evaluación. |
| `POST` | `/api/v1/credit/applications/:applicationId/recommendation` | `loans.recommend` | Recomendación favorable/desfavorable. |
| `POST` | `/api/v1/credit/applications/:applicationId/decision` | `loans.decide` | Aprueba o rechaza; exige recomendación. |
| `POST` | `/api/v1/credit/applications/:applicationId/disburse` | `loans.disburse` | Desembolso atómico; `Idempotency-Key`. |
| `GET` | `/api/v1/loans` | `loans.read` / `loans.apply` / `loans.collect` | Préstamos; el socio solo ve los propios. |
| `GET` | `/api/v1/loans/:loanId` | propio o `loans.read` | Detalle, cronograma, devengos y comprobantes. |
| `GET` | `/api/v1/loans/:loanId/schedule` | propio o `loans.read` | Cronograma de cuotas. |
| `GET` | `/api/v1/loans/:loanId/accruals` | propio o `loans.read` | Devengos de interés y asiento. |
| `POST` | `/api/v1/loans/:loanId/accruals/simulate` | `loans.read` / `loans.collect` | Genera devengos idempotentes hasta la fecha de corte. |
| `GET` | `/api/v1/loans/:loanId/receipts` | propio o `loans.read` | Comprobantes del préstamo. |
| `POST` | `/api/v1/loans/:loanId/payments` | `loans.collect` | Pago de cuota; `Idempotency-Key`. |
| `GET` | `/api/v1/credit/receipts/:receiptId` | propio o `loans.read` | Comprobante con imputaciones. |

### Políticas y versionado

`credit.credit_products` guarda el producto (`code`, `name`, `active`) y
`credit.credit_policy_versions` cada versión de condiciones. `POST /credit/policies`
crea la versión 1; `PATCH /credit/policies/:policyId` inserta una nueva versión y
cierra la anterior con `effective_to`. Los préstamos existentes conservan el
snapshot de tasa, método, frecuencia, plazo y política con el que se desembolsaron.

Campos principales de la política:

- **Antigüedad y aportaciones:** `minMembershipMonths`, `minContributionMonths`,
  `contributionLookbackMonths`, `maxPendingContributionPeriods`,
  `maxMissedContributionPeriods`, `maxActiveLoans`.
- **Monto y plazo:** `minAmount`, `maxAmount`, `minTermMonths`, `maxTermMonths`,
  `allowedTermMonths`.
- **Tasa y amortización:** `interestRatePercent`, `interestRatePeriod`
  (`annual|monthly`), `rateConvention` (`nominal|effective`), `amortizationMethod`
  (`french|constant_principal|simple_interest|outstanding_balance`),
  `paymentFrequencyMonths` (`1|2|3|6|12`).
- **Límites:** `limitBySavings` + `savingsMultiplier`, `limitByPaymentCapacity` +
  `paymentCapacityRatio`, `limitByHistory` + `firstCreditLimitRatio` /
  `lateHistoryLimitRatio`.
- **Requisitos:** `requireGuarantor`, `allowPrepayment`, `blockIfLoanOverdue`,
  `requiresSeparateApproval`.

### Elegibilidad

`POST /api/v1/credit/eligibility/evaluate`

```json
{
  "memberId": "uuid",
  "policyId": "uuid-de-la-versión-de-política",
  "cutoffDate": "2026-11-22",
  "termMonths": 12,
  "amount": "100.00",
  "monthlyIncome": "500.00",
  "monthlyExpenses": "200.00",
  "monthlyDebts": "0.00"
}
```

El servidor valida, en este orden, y devuelve `eligible`, `reasons[]`, `metrics` y
`limits`:

1. Socio existente, activo y con antigüedad mínima.
2. Períodos de aportación pagados dentro del lookback y pendientes/moras dentro de
   los topes.
3. Cantidad de préstamos activos (`maximumActiveLoans`) y mora en devengos o
   cuotas (`blockIfLoanOverdue`).
4. Saldo de aportaciones y límite por ahorro (`saldo × savingsMultiplier`).
5. Capacidad de pago: `(ingresos - egresos - deudas) × paymentCapacityRatio`,
   convertida a principal según tasa, plazo y frecuencia.
6. Límite por historial: primer crédito, al día o con mora.
7. `finalMaximum = min(maxAmount, límites aplicables)`; debe ser ≥ `minAmount`.

Códigos de razón habituales: `MEMBERSHIP_NOT_ACTIVE`,
`MEMBERSHIP_BELOW_MINIMUM`, `CONTRIBUTION_PERIODS_BELOW_MINIMUM`,
`PENDING_PERIODS_EXCEEDED`, `MISSED_PERIODS_EXCEEDED`,
`ACTIVE_LOANS_LIMIT_REACHED`, `LOAN_OVERDUE`, `NO_SAVINGS_BALANCE`,
`PAYMENT_CAPACITY_REQUIRED`, `LIMIT_BELOW_MINIMUM`,
`AMOUNT_EXCEEDS_ELIGIBLE_LIMIT`.

### Flujo de la solicitud

`draft` → `submitted` → `evaluating` → `recommended` → `approved` / `rejected`.
El desembolso crea el préstamo y deja la solicitud en `active`; al liquidarse el
préstamo pasa a `closed`.

- `POST /credit/applications` acepta `submit: true` para presentar en el mismo
  paso. En borrador la solicitud no exige elegibilidad; al presentar, evaluar,
  recomendar, aprobar y desembolsar se revalida en servidor.
- `PATCH` solo aplica a `draft` y exige la `version` actual; una versión distinta
  responde `409 VERSION_CONFLICT`.
- `decision` exige una recomendación previa (`409 RECOMMENDATION_REQUIRED`). Al
  aprobar se guarda `amount_approved` en `credit.application_decisions`.
- `request-documents` crea filas en `credit.application_document_requests` y
  deja la solicitud en `documents_required`.
- La aplicación de prueba no crea tablas nuevas: usa las 14 tablas reales del
  esquema `credit`.

### Desembolso atómico

`POST /api/v1/credit/applications/:applicationId/disburse`

```json
{
  "disbursementDate": "2026-11-22",
  "method": "cash",
  "idempotencyKey": "desembolso-SOL-CR-001"
}
```

Dentro de `dataSource.transaction`:

1. Bloquea asociación, solicitud y fondo `loan`; valida período abierto y caja.
2. Revalida elegibilidad, estado del socio y monto aprobado.
3. Crea `credit.loans` con snapshot de condiciones y `credit.loan_installments`
   con el cronograma.
4. Crea `finance.disbursements` (egreso del fondo) y el asiento
   **débito `LOAN-RECEIVABLE` / crédito `LOAN-CASH`** por el principal.
5. Actualiza la solicitud a `active`, registra el evento de estado y completa
   `audit.idempotency_requests`.
6. Audita `credit.loan_disbursed`.

Las cuentas `LOAN-RECEIVABLE` (cartera) y `LOAN-INT-RECV` (interés por cobrar) se
crean de forma idempotente en el fondo `loan` la primera vez que se usa el módulo.

Métodos de amortización:

| Método | Cálculo |
|---|---|
| `french` | Cuota fija; interés sobre saldo insoluto; última cuota ajusta capital. |
| `constant_principal` | Capital constante; interés sobre saldo insoluto. |
| `simple_interest` | Interés corriente por período; capital al vencimiento. |
| `outstanding_balance` | Interés sobre saldo pendiente; capital al vencimiento. |

Los montos se calculan en centavos y se redondean a 2 decimales; el cronograma
siempre suma exactamente el principal.

### Pagos y devengos

`POST /api/v1/loans/:loanId/payments` requiere `loans.collect` e
`Idempotency-Key`. Dentro de una transacción:

1. Bloquea préstamo y fondo; valida estado y período.
2. Devenga automáticamente los intereses vencidos hasta `paidAt` (idempotente por
   préstamo/cuota/período).
3. Valida que el pago no exceda la deuda (`422 PAYMENT_EXCEEDS_DEBT`).
4. Imputa primero **mora** (si existiera), luego **interés** y finalmente
   **capital**; registra `finance.payment_allocations` con sus componentes.
5. Actualiza `loan_installments`, `credit.loans` (`principal_outstanding`,
   `interest_outstanding`) y el estado (`active|overdue|settled`).
6. Crea `finance.payment_receipts` y el asiento
   **débito `LOAN-CASH` / crédito `LOAN-INT-RECV` + `LOAN-RECEIVABLE`**.
7. Audita `credit.loan_payment_recorded`.

`POST /api/v1/loans/:loanId/accruals/simulate` con `{ "cutoffDate": "YYYY-MM-DD" }`
genera un devengo por cuota vencida todavía no devengada, con estado `pending` u
`overdue`, y su asiento **débito `LOAN-INT-RECV` / crédito `LOAN-INCOME`**.
Es idempotente y audita `credit.interest_accrued`.

Ejemplo de comprobante:

```json
{
  "data": {
    "receiptNumber": "RC-2026-000003",
    "paymentKind": "loan_payment",
    "amount": "10.00",
    "loan": { "loanNumber": "CR-001" },
    "journalEntry": { "entryNumber": "JE-LOAN-000005" },
    "allocations": [
      { "installmentNo": 1, "appliedAmount": "1.00", "principal": "0.00", "interest": "1.00", "penalty": "0.00" },
      { "installmentNo": 1, "appliedAmount": "7.88", "principal": "7.88", "interest": "0.00", "penalty": "0.00" }
    ]
  }
}
```

### Acceso propio vs ajeno

`GET /loans`, `GET /loans/:loanId`, el cronograma, los devengos, los comprobantes y
el detalle de solicitudes aplican autorización por objeto:

- Un socio con `loans.apply` solo ve sus propios préstamos, solicitudes y
  comprobantes; un recurso ajeno responde `403 FORBIDDEN`.
- `loans.read`, `loans.collect`, `loans.disburse`, `loans.evaluate`,
  `loans.recommend`, `loans.decide`, `loans.policy` o el rol `admin` acceden a
  todo el padrón de la asociación.
- Los comandos de evaluación, recomendación, decisión, desembolso y cobro exigen
  el permiso específico, no solo lectura.

### Auditoría

Eventos escritos en `audit.audit_events`:

`credit.policy_created`, `credit.policy_version_created`,
`credit.policy_status_changed`, `credit.eligibility_evaluated`,
`credit.application_created`, `credit.application_updated`,
`credit.application_submitted`, `credit.documents_requested`,
`credit.application_evaluated`, `credit.recommendation_recorded`,
`credit.decision_recorded`, `credit.loan_disbursed`, `credit.interest_accrued` y
`credit.loan_payment_recorded`.

## Seguro: planes, pólizas, beneficiarios y reclamos

Módulo `modules/insurance`. Persiste en `insurance.programs`,
`insurance.program_versions`, `insurance.member_coverages`,
`insurance.premium_obligations`, `insurance.beneficiaries`,
`insurance.benefit_claims`, `insurance.claim_status_events`,
`insurance.claim_documents` y `insurance.claim_payouts`. Las liquidaciones usan
`finance.disbursements` y el libro mayor `finance.journal_*`.

Permisos:

- Lectura: `insurance.read` (el socio solo ve sus propios recursos).
- Administración: `insurance.collect` (tesorería o rol `admin`).
- El rol `admin` es comodín. `members.manage` también habilita el alcance
  administrativo sobre cualquier socio.
- Los endpoints del propio socio usan `requireSelfOrPermission('insurance.collect')`;
  un recurso ajeno responde `403 FORBIDDEN`.

### Endpoints

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| `GET` | `/api/v1/insurance/coverages` | `insurance.read` | Catálogo de planes con versión vigente, cobertura y condiciones. |
| `GET` | `/api/v1/insurance/coverages/:programId` | `insurance.read` | Detalle del plan y todas sus versiones. |
| `POST` | `/api/v1/insurance/coverages` | `insurance.collect` | Crea plan + versión 1. Fondo `insurance` por defecto. |
| `PATCH` | `/api/v1/insurance/coverages/:programId` | `insurance.collect` | Crea una nueva versión y cierra la anterior. |
| `PATCH` | `/api/v1/insurance/coverages/:programId/status` | `insurance.collect` | Activa o desactiva el plan (`{ active, reason? }`). |
| `GET` | `/api/v1/insurance/policy` | `insurance.read` | Plan vigente (compatibilidad con póliza inicial). |
| `PUT` | `/api/v1/insurance/policy` | `insurance.collect` | Alias versionado de actualización; requiere `programId`. |
| `GET` | `/api/v1/insurance/policies` | `insurance.read` | Pólizas por socio con cobertura usada/disponible. |
| `POST` | `/api/v1/insurance/policies` | `insurance.collect` | Emite una póliza para un socio. |
| `GET` | `/api/v1/insurance/policies/:policyId` | propio o `insurance.collect` | Detalle de póliza. |
| `PATCH` | `/api/v1/insurance/policies/:policyId/status` | `insurance.collect` | Cambia el estado de la póliza. |
| `GET` | `/api/v1/insurance/beneficiaries?memberId=` | propio o `insurance.collect` | Beneficiarios, total de porcentajes y completitud. |
| `POST` | `/api/v1/insurance/beneficiaries` | propio o `insurance.collect` | Registra beneficiario y cifra la identificación. |
| `GET` | `/api/v1/insurance/beneficiaries/:beneficiaryId` | propio o `insurance.collect` | Detalle con PII enmascarada. |
| `PATCH` | `/api/v1/insurance/beneficiaries/:beneficiaryId` | propio o `insurance.collect` | Actualiza y revalida porcentajes. |
| `DELETE` | `/api/v1/insurance/beneficiaries/:beneficiaryId` | propio o `insurance.collect` | Baja lógica (`valid_to`), sin borrado físico. |
| `GET` | `/api/v1/insurance/claims` | `insurance.read` | Reclamos paginados; el socio solo ve los propios. |
| `POST` | `/api/v1/insurance/claims` | propio o `insurance.collect` | Registra un reclamo con póliza vigente. |
| `GET` | `/api/v1/insurance/claims/:claimId` | propio o `insurance.collect` | Detalle, historial de estados y liquidaciones. |
| `POST` | `/api/v1/insurance/claims/:claimId/evaluate` | `insurance.collect` | Avanza verificación/evaluación. |
| `POST` | `/api/v1/insurance/claims/:claimId/advance` | `insurance.collect` | Alias de avance con `toStatus`; permite aprobar con monto. |
| `POST` | `/api/v1/insurance/claims/:claimId/approve` | `insurance.collect` | Aprueba monto dentro de la cobertura disponible. |
| `POST` | `/api/v1/insurance/claims/:claimId/reject` | `insurance.collect` | Rechazo terminal con motivo. |
| `POST` | `/api/v1/insurance/claims/:claimId/deliver` | `insurance.collect` | Liquidación atómica con `Idempotency-Key`. |
| `GET` | `/api/v1/insurance/initial-payments` | `insurance.read` | Obligaciones de prima o pago inicial por póliza. |

### Crear plan y póliza

```json
POST /api/v1/insurance/coverages
{
  "code": "VIDA-STD",
  "name": "Seguro de Vida Estándar",
  "coverageKind": "life",
  "effectiveFrom": "2026-11-22",
  "premiumAmount": "0.00",
  "fixedDeathBenefit": "1000.00",
  "coverageDurationMonths": 12,
  "conditions": { "coverageAmount": "1000.00", "event": "death" }
}
```

```json
POST /api/v1/insurance/policies
{
  "memberId": "uuid",
  "programVersionId": "uuid",
  "startsOn": "2026-11-22",
  "status": "active"
}
```

Una póliza solo puede pasar de `pending` a `active`, y de `active` a
`expired`, `lapsed` o `cancelled`. No se permite reactivar una póliza terminada.
La cobertura disponible es `fixedDeathBenefit` (o `conditions.coverageAmount`)
menos la suma de reclamos `approved` y `paid` de la misma póliza.

### Beneficiarios y PII

- La suma de porcentajes activos (`valid_to` nulo o futuro) **no puede exceder
  100%**. Si se omite `allocationPercent`, se asigna el porcentaje disponible.
- La respuesta incluye `identityLast4` y `identityProtected`; nunca devuelve el
  número completo de identificación.
- El número se guarda cifrado con AES-256-GCM en `core.persons.identity_ciphertext`
  y su HMAC en `identity_lookup_hmac`.
- La baja es lógica: marca `valid_to`; el historial y la auditoría se conservan.
- La designación se considera completa cuando los porcentajes activos suman 100%.

### Flujo del reclamo

```
submitted -> verifying -> evaluating -> approved -> paid
      \___________\____________\-> rejected
```

- `POST /claims` valida que la póliza esté `active`, dentro de `starts_on`/`ends_on`
  en la fecha del siniestro, que la versión del plan esté vigente y que el monto
  solicitado no supere la cobertura disponible.
- `evaluate`/`advance` solo permiten transiciones válidas; aprobar exige que el
  reclamo esté en `evaluating`.
- `approve` valida `approvedAmount <= requestedAmount` y
  `approvedAmount <= cobertura disponible`.
- `reject` es terminal y exige motivo.
- `deliver` exige `approved`, valida la póliza y la cobertura otra vez, bloquea
  la fila del reclamo y del fondo, verifica la caja del fondo `insurance` y
  ejecuta en una transacción:
  - `finance.disbursements` (`kind=insurance_claim`),
  - asiento cuadrado **débito `INS-EXPENSE` / crédito `INS-CASH`**,
  - `insurance.claim_payouts`,
  - cambio del reclamo a `paid` y evento `approved -> paid`.
- La liquidación acepta `Idempotency-Key`; un replay devuelve `200` y el mismo
  reclamo sin crear otro asiento.
- Si la caja no alcanza: `422 INSUFFICIENT_FUNDS`; si la cobertura no alcanza:
  `422 CLAIM_EXCEEDS_COVERAGE`; si la póliza no está vigente:
  `422 POLICY_NOT_ACTIVE`.

### Acceso propio vs ajeno

- Un socio con `insurance.read` solo accede a sus pólizas, beneficiarios y
  reclamos. Consultar un recurso de otro socio responde `403 FORBIDDEN`.
- `insurance.collect` o `members.manage` acceden a todo el padrón de la
  asociación.
- El rol `admin` pasa cualquier verificación.

### Auditoría

Eventos en `audit.audit_events`:

`insurance.coverage_created`, `insurance.coverage_version_created`,
`insurance.coverage_status_changed`, `insurance.policy_created`,
`insurance.policy_status_changed`, `insurance.beneficiary_created`,
`insurance.beneficiary_updated`, `insurance.beneficiary_deleted`,
`insurance.claim_created`, `insurance.claim_status_changed`,
`insurance.claim_approved`, `insurance.claim_rejected` e
`insurance.claim_paid`.

Los valores auditados no incluyen PII en claro: solo identificadores, estado,
porcentajes, montos, números de comprobante/asiento y saldos de caja.

## Gobernanza: actividades, reuniones, asistencia, justificaciones y multas

Módulo `modules/governance`. Persiste en `governance.activities`,
`governance.activity_assignees`, `governance.meetings`, `governance.meeting_invitees`,
`governance.meeting_responses`, `governance.attendance_records`,
`governance.meeting_justifications`, `governance.meeting_minutes`,
`governance.meeting_agreements`, `governance.meeting_documents`,
`governance.fine_policies` y `governance.fines`. El pago de multas usa
`finance.payment_receipts`, `finance.payment_allocations`, `finance.journal_entries`
y `finance.journal_lines` sobre el fondo `fine`.

Permisos:

- Lectura institucional: `governance.read`; administración: `governance.manage`.
- Convocatorias: `meetings.create`; respuestas del socio: `meetings.respond`.
- Asistencia: `attendance.record`; revisión de multas: `fines.review`.
- Aprobación/exoneración: `fines.approve`; cobro: `fines.collect`.
- El rol `admin` es comodín.
- Justificaciones y multas propias usan `requireSelfOrPermission`; un socio no
  puede consultar ni justificar recursos de otro socio (`403 FORBIDDEN`).

### Endpoints

| Método | Ruta | Permiso | Uso |
|---|---|---|---|
| `GET` | `/api/v1/governance/activities` | `governance.read` | Lista paginada de actividades con filtros `status`, `priority`, `ownerMemberId`, `search`. |
| `POST` | `/api/v1/governance/activities` | `governance.manage` | Crea/programa actividad: `{ title, description?, owner?, date?, dueAt?, priority, assigneeIds? }`. |
| `GET` | `/api/v1/governance/activities/:activityId` | `governance.read` | Detalle con propietario y responsables. |
| `PATCH` | `/api/v1/governance/activities/:activityId` | `governance.manage` | Edita o reprograma; valida transiciones de estado. |
| `POST` | `/api/v1/governance/activities/:activityId/status` | `governance.manage` | `{ status, note? }`; finaliza o cancela. |
| `GET` | `/api/v1/governance/meetings` | `governance.read` o permisos de reunión | Todas las reuniones con conteos de convocados, respuestas y asistencia. |
| `POST` | `/api/v1/governance/meetings` | `meetings.create` | Programa reunión en `draft`: `{ title, type, date/startsAt, agenda[], inviteeIds[], confirmationDeadline?, documentIds[] }`. |
| `GET` | `/api/v1/governance/meetings/:meetingId` | `governance.read` o invitado | Detalle con convocados, respuestas, asistencia, justificaciones, multas, minuta y acuerdos. |
| `PATCH` | `/api/v1/governance/meetings/:meetingId` | `governance.manage` | Solo en `draft`; acepta `version`/`expectedUpdatedAt` para control optimista. |
| `POST` | `/api/v1/governance/meetings/:meetingId/publish` | `meetings.create` | Pasa de `draft` a `published` y habilita respuestas. |
| `POST` | `/api/v1/governance/meetings/:meetingId/cancel` | `governance.manage` | `{ reason }`; cancela una reunión en borrador o publicada. |
| `POST` | `/api/v1/governance/meetings/:meetingId/close` | `governance.manage` | `{ minutes, agreements[], generateFines? }`; cierra la reunión y genera multas sin duplicarlas. |
| `GET` | `/api/v1/governance/meetings/:meetingId/attendance` | `attendance.record` | Asistencia registrada. |
| `PUT` | `/api/v1/governance/meetings/:meetingId/attendance` | `attendance.record` | `{ records: [{ memberId, status, note? }] }`; upsert masivo por reunión/socio. |
| `POST` | `/api/v1/governance/meetings/:meetingId/attendance` | `attendance.record` | Registro individual con la misma validación. |
| `GET` | `/api/v1/governance/justifications` | `governance.read`, `fines.*` o `meetings.respond` | Justificaciones paginadas; el socio solo ve las propias. |
| `POST` | `/api/v1/governance/justifications` | propio o `governance.manage` | `{ meetingId, memberId?, explanation, fileId? }`; crea justificación `pending`. |
| `GET` | `/api/v1/governance/justifications/:justificationId` | propio o `governance.manage`/`fines.*` | Detalle; acceso ajeno `403`. |
| `POST` | `/api/v1/governance/justifications/:justificationId/review` | `fines.review` o `fines.approve` | `{ decision: "approve"\|"reject", note }`. |
| `GET` | `/api/v1/governance/fine-rules` | `governance.read` o `fines.*` | Política vigente de multas o valores por defecto. |
| `PUT` | `/api/v1/governance/fine-rules` | `fines.approve` | Versiona la política: `{ enabled, fineAmount, mandatoryMeetingTypes[], justificationDays, requiresApproval }`. |
| `POST` | `/api/v1/governance/meetings/:meetingId/fines/generate` | `fines.review` | Genera multas para ausentes sin justificación aprobada; idempotente por reunión/socio. |
| `GET` | `/api/v1/meetings` | `meetings.respond` o `governance.read` | Reuniones donde el socio está invitado, con su respuesta y asistencia. |
| `GET` | `/api/v1/meetings/:meetingId` | invitado o `governance.read` | Detalle visible para el invitado; no invitado `403`. |
| `POST` | `/api/v1/meetings/:meetingId/responses` | `meetings.respond` | `{ response: "confirm"\|"cannot-attend", justification?, note? }`; valida invitación y plazo. |
| `GET` | `/api/v1/fines` | `fines.review`/`fines.collect`/`fines.approve` o propio | Multas con filtros `status`, `meetingId`, `memberId`; el socio solo ve las propias. |
| `GET` | `/api/v1/fines/:fineId` | propio o `fines.collect` | Detalle de multa con comprobantes de pago. |
| `POST` | `/api/v1/fines/:fineId/approve` | `fines.approve` | `{ note? }`; aprueba una multa pendiente. |
| `POST` | `/api/v1/fines/:fineId/exempt` | `fines.approve` | `{ reason }`; exoneración lógica (`waived`), nunca borrado. |
| `POST` | `/api/v1/fines/:fineId/pay` | `fines.collect` | `{ amount, method, paidAt?, idempotencyKey? }` con `Idempotency-Key`; cobro atómico al fondo `fine`. |

### Reglas de negocio

- Actividades: `pending → in_progress → completed` y cancelación desde estados
  abiertos; `completed` y `cancelled` son terminales.
- Reuniones: `draft → published → completed`, con cancelación desde `draft` o
  `published`; una reunión cerrada o cancelada no admite cambios.
- Solo los invitados responden y solo con la reunión `published` y antes de
  `confirmationDeadline`. "Confirmo" no equivale a asistencia.
- La asistencia acepta `present`, `absent`, `late` y `justified`. El estado
  `justified` exige una justificación `approved`.
- El registro de asistencia es un upsert por `(meeting_id, member_id)`, por lo que
  no genera duplicados.
- Las multas solo aplican si la política está habilitada y el tipo de reunión está
  en `mandatoryMeetingTypes` (por defecto `assembly`). Se multa al ausente sin
  justificación aprobada y la restricción única `(meeting_id, member_id)` impide
  una segunda multa por el mismo evento.
- Al aprobar una justificación: la asistencia pasa a `justified` y la multa
  `proposed`/`pending_approval`/`approved` del mismo socio/reunión pasa a `waived`.
  Una multa ya pagada no se revierte.
- Una multa debe estar `approved` para pagarse. Se admiten pagos parciales; al
  cubrir el total pasa a `paid`.

### Pago de multa: transacción e idempotencia

`POST /api/v1/fines/:fineId/pay` ejecuta en `dataSource.transaction`:

1. Bloquea la asociación, la multa y el fondo `fine`; valida estado y pendiente.
2. Verifica período abierto y obtiene caja/cuentas del fondo.
3. Crea un comprobante `fine_payment` y su imputación en
   `finance.payment_allocations.fine_id`.
4. Registra el asiento cuadrado **débito `FINE-CASH` / crédito `FINE-INCOME`**.
5. Acumula `paid_amount` y marca la multa `paid` si corresponde.
6. Con `Idempotency-Key`, el replay devuelve `200` y el mismo comprobante sin
   duplicar asientos; una clave usada con otro cuerpo responde
   `409 IDEMPOTENCY_KEY_REUSED`.

### Acceso propio vs ajeno

- El socio consulta únicamente sus justificaciones y multas; un recurso ajeno
  responde `403 FORBIDDEN` mediante `requireSelfOrPermission`.
- El invitado solo consulta sus reuniones; `governance.read` accede a todas.
- `governance.manage`, `fines.review`, `fines.approve`, `fines.collect` y `admin`
  acceden al padrón completo.

### Auditoría

Eventos en `audit.audit_events`:

`governance.activity_created`, `governance.activity_updated`,
`governance.activity_status_changed`, `governance.meeting_created`,
`governance.meeting_updated`, `governance.meeting_published`,
`governance.meeting_cancelled`, `governance.meeting_closed`,
`governance.meeting_response_recorded`, `governance.attendance_recorded`,
`governance.justification_submitted`, `governance.justification_approved`,
`governance.justification_rejected`, `governance.fine_rules_updated`,
`governance.fines_generated`, `governance.fine_approved`,
`governance.fine_exempted` y `governance.fine_paid`.

## Notificaciones

Todos los endpoints requieren `authenticateJwt` y `requireSelfOrPermission('members.manage')`:
un socio accede solo a su bandeja; administración puede indicar `memberId`.

Las operaciones administrativas relevantes crean avisos en
`notifications.member_notifications`: decisión de crédito, desembolso, pago de cuota,
aportación registrada, publicación de reunión y revisión de justificación. El Portal del
Socio los consulta con polling ligero y marca lecturas mediante `PATCH`.

### `GET /api/v1/notifications`
Parámetros: `filter=all|unread|read` (por defecto `all`), `kind`, `search`,
`memberId` (solo administración), `page`, `limit` (máximo 100).

Devuelve `data[]` con `id`, `memberId`, `kind`, `title`, `message`, `read`, `readAt`,
`createdAt`, `relatedEntity` y `meta` con paginación más `unread`. Solo se consultan
notificaciones del socio vinculado a `auth.users.person_id → core.members.person_id`.

### `GET /api/v1/notifications/unread-count`
Devuelve `{ data: { memberId, unread, count } }` para la campana.

### `PATCH /api/v1/notifications/:notificationId/read`
Marca una notificación como leída. Es idempotente: conserva el primer `read_at`.
Un socio que intenta marcar una notificación ajena recibe `403 FORBIDDEN`.

### `POST /api/v1/notifications/read-all`
Cuerpo opcional `{ "kind": "contributions", "memberId": "uuid" }`. Marca como leídas
todas las pendientes del socio (o del `memberId` indicado por administración) y devuelve
`{ updated, memberId, unread }`.

Datos: `notifications.member_notifications`, `notifications.member_preferences`.

## Reportes

Requieren `reports.view` o `members.manage` (el rol `admin` es comodín). Se calculan en
servidor con datos reales de `app_dev`; no se acepta `associationId` del cliente.

### `GET /api/v1/reports`
Catálogo de claves disponibles: `summary`, `fund-statement`, `loan-portfolio`,
`contributions`, `savings-accounts`, `profit-distributions`, `receipts`,
`insurance`, `governance`.

### `GET /api/v1/reports/:reportKey`
Parámetros: `period=YYYY-MM` o `from`/`to` (`YYYY-MM-DD`), `format=json|csv`.

| Clave | Contenido |
|---|---|
| `summary` | Consolidado de fondos, cartera, aportaciones, seguros y gobernanza. |
| `fund-statement` | Saldos por fondo, cuentas contables, débitos/créditos y actividad del rango. |
| `loan-portfolio` | Préstamos por estado, capital/interés pendiente, mora por antigüedad y principales deudores. |
| `contributions` | Esperado, cobrado y pendiente por socio y período, con tasa de cobro. |
| `savings-accounts` | Certificados, ahorro ordinario y fondo voluntario por socio, con bloqueo y disponible. |
| `profit-distributions` | Lotes de rendimientos, montos, pesos y asignaciones. |
| `receipts` | Comprobantes secuenciales con medio de pago, capital, interés y penalidad. |
| `insurance` | Programas activos, coberturas, primas, reclamos y liquidaciones. |
| `governance` | Reuniones, asistencia, justificaciones y multas por estado. |

Respuesta JSON:

```json
{
  "data": { "…": "métricas del reporte" },
  "meta": {
    "reportKey": "fund-statement",
    "generatedAt": "2026-11-23T…Z",
    "range": { "from": "2026-11-01", "to": "2026-11-30", "period": "2026-11" },
    "organization": { "id": "uuid", "code": "ASOCIA", "currency": "USD", "timezone": "America/Guayaquil" }
  },
  "table": { "columns": [{ "key": "code", "label": "Fondo" }], "rows": [] },
  "traceId": "uuid"
}
```

`format=csv` devuelve `text/csv` con `Content-Disposition: attachment` y neutraliza la
inyección de fórmulas (celdas que empiezan por `=`, `+`, `-` o `@`).

Datos: `finance.*`, `credit.*`, `savings.*`, `insurance.*`, `governance.*`, `core.*`.

## Auditoría

### `GET /api/v1/audit/events`
Requiere `reports.view` o `members.manage`; un socio recibe `403 FORBIDDEN`. Consulta
`audit.audit_events` de la asociación del token.

Filtros: `eventType` (o su alias `action`), `entitySchema`, `entityTable`, `entityId`,
`actorUserId`, `outcome=success|failure|denied`, `search`, `from`, `to`, `page`,
`limit` (máximo 100) y `sort=asc|desc`.

Cada evento devuelve `action`, `outcome`, `entity { schema, table, id }`,
`actor { userId, name, email, roles }`, `actorRoles`, `reason`, `before`, `after`,
`requestId` y `occurredAt`. `meta` incluye paginación y los filtros aplicados.

## Códigos de error

| Código | HTTP | Significado |
|---|---|---|
| `VALIDATION_ERROR` | 422 | Payload no cumple zod |
| `AUTH_TOKEN_REQUIRED` | 401 | Falta el header Bearer |
| `INVALID_TOKEN` / `TOKEN_EXPIRED` | 401 | Token inválido o expirado |
| `SESSION_REVOKED` | 401 | La sesión fue cerrada o expiró |
| `INVALID_CREDENTIALS` | 401 | Correo o contraseña incorrectos |
| `FORBIDDEN` | 403 | Permiso insuficiente o recurso ajeno |
| `ACCOUNT_LOCKED` | 403 | Bloqueo temporal por intentos fallidos |
| `USER_INACTIVE` | 403 | Cuenta no habilitada |
| `PASSWORD_LOGIN_DISABLED` | 403 | Acceso por contraseña deshabilitado |
| `EMAIL_ALREADY_REGISTERED` | 409 | El correo ya está registrado |
| `IDENTITY_ALREADY_REGISTERED` | 409 | La identificación ya está registrada |
| `PERSON_ALREADY_MEMBER` | 409 | La persona ya es socia de la organización |
| `PERSON_BELONGS_TO_OTHER_ASSOCIATION` | 409 | La persona pertenece a otra asociación |
| `MEMBER_STATUS_UNCHANGED` | 409 | El socio ya tiene el estado solicitado |
| `VERSION_CONFLICT` | 409 | Conflicto de versión optimista |
| `INVALID_STATUS_TRANSITION` | 422 | Transición de membresía no permitida |
| `DUPLICATE_RESOURCE` | 409 | Otro dato único en conflicto |
| `MEMBER_NOT_FOUND` | 404 | Socio inexistente en la organización |
| `PERSON_NOT_FOUND` | 404 | Persona inexistente |
| `FUND_NOT_FOUND` | 404 | Fondo inexistente en la organización |
| `FUND_INACTIVE` | 409 | El fondo no admite movimientos |
| `FUND_NOT_CONFIGURED` | 500 | Faltan cuentas contables o caja del fondo |
| `CONTRIBUTION_EXCEEDS_PENDING` | 422 | El monto supera el pendiente del período |
| `NO_ACTIVE_CONTRIBUTION_PLAN` | 422 | No hay plan de aportación aplicable |
| `DUE_NOT_PAYABLE` | 409 | La obligación está exonerada o cancelada |
| `PERIOD_CLOSED` | 409 | El período del fondo está cerrado |
| `MEMBER_NOT_ELIGIBLE_FOR_CONTRIBUTION` | 409 | Estado del socio no permite aportar |
| `MEMBER_NOT_ELIGIBLE_FOR_MOVEMENT` | 409 | Estado del socio no permite movimientos |
| `MEMBER_NOT_ELIGIBLE_FOR_VOLUNTARY_DEPOSIT` | 409 | Estado del socio no permite depositar al fondo voluntario |
| `VOLUNTARY_DEPOSIT_BELOW_MINIMUM` | 422 | El depósito no alcanza el mínimo configurado |
| `INSUFFICIENT_VOLUNTARY_FUND_AVAILABLE` | 422 | El monto supera el fondo voluntario no bloqueado |
| `SAVINGS_WITHDRAWAL_OUTSIDE_ANNUAL_CLOSE` | 422 | Retiro ordinario fuera del mes de cierre anual |
| `INSUFFICIENT_FUNDS` | 422 | La caja del fondo no cubre el egreso |
| `INSUFFICIENT_MEMBER_BALANCE` | 422 | El saldo del socio no cubre el retiro/reverso |
| `MEMBER_MOVEMENT_REQUIRES_SAVINGS_FUND` | 422 | Movimiento por socio fuera del fondo de ahorro |
| `MEMBER_MOVEMENT_NOT_ALLOWED` | 422 | Ingreso/egreso administrativo con socio |
| `IDEMPOTENCY_KEY_REUSED` | 409 | La key se usó con otro cuerpo |
| `IDEMPOTENCY_IN_PROGRESS` | 409 | La operación con la key sigue en proceso |
| `IDEMPOTENCY_KEY_USED` | 409 | La key pertenece a una operación fallida/expirada |
| `CONTRIBUTION_ALREADY_REVERSED` | 409 | La aportación ya fue revertida |
| `RECEIPT_NOT_CONFIRMED` | 409 | El comprobante no está confirmado |
| `RECEIPT_NOT_FOUND` | 404 | Comprobante inexistente |
| `LEDGER_ENTRY_NOT_FOUND` | 404 | Asiento inexistente |
| `CREDIT_POLICY_NOT_FOUND` | 404 | Política o versión de política inexistente |
| `CREDIT_POLICY_INACTIVE` | 409 | Producto de crédito inactivo |
| `CREDIT_POLICY_NOT_EFFECTIVE` | 409 | Política no vigente para la fecha |
| `CREDIT_PRODUCT_CODE_EXISTS` | 409 | Código de producto duplicado |
| `CREDIT_APPLICATION_NOT_FOUND` | 404 | Solicitud inexistente |
| `APPLICATION_NOT_EDITABLE` | 409 | Solo se edita un borrador |
| `INVALID_APPLICATION_TRANSITION` | 409 | Transición de solicitud no permitida |
| `MEMBER_NOT_ELIGIBLE` | 422 | El socio no cumple la elegibilidad |
| `AMOUNT_EXCEEDS_ELIGIBLE_LIMIT` | 422 | Monto sobre el límite elegible |
| `AMOUNT_OUT_OF_POLICY_RANGE` | 422 | Monto fuera del rango de la política |
| `TERM_OUT_OF_POLICY_RANGE` | 422 | Plazo fuera del rango de la política |
| `TERM_NOT_ALLOWED` | 422 | Plazo no incluido en los permitidos |
| `TERM_NOT_ALIGNED_WITH_FREQUENCY` | 422 | Plazo no divisible por la frecuencia |
| `EVALUATION_REQUIRED` | 409 | Falta evaluación de elegibilidad |
| `RECOMMENDATION_REQUIRED` | 409 | Falta recomendación previa |
| `APPLICATION_NOT_APPROVED` | 409 | La solicitud no está aprobada |
| `APPROVED_AMOUNT_EXCEEDS_REQUEST` | 422 | Monto aprobado mayor al solicitado |
| `LOAN_NOT_FOUND` | 404 | Préstamo inexistente en la organización |
| `LOAN_NOT_PAYABLE` | 409 | Préstamo no admite pagos en su estado |
| `PAYMENT_EXCEEDS_DEBT` | 422 | El pago supera la deuda pendiente |
| `INVALID_CUTOFF_DATE` | 422 | Fecha de corte inválida |
| `GUARANTOR_REQUIRED` | 422 | La política exige garante |
| `GUARANTOR_NOT_FOUND` | 422 | Garante inexistente |
| `DOCUMENT_NOT_FOUND` | 422 | Documento inexistente en la organización |
| `PAYMENT_ALLOCATION_FAILED` | 500 | No se pudo imputar el pago completo |
| `PROFIT_PERIOD_NOT_CLOSED` | 422 | Solo se distribuyen períodos cerrados |
| `PROFIT_DISTRIBUTION_ALREADY_EXISTS` | 409 | El período ya tiene una distribución |
| `INSUFFICIENT_DISTRIBUTABLE_INCOME` | 422 | El monto supera los ingresos netos disponibles |
| `NO_VOLUNTARY_FUND_BALANCES` | 422 | No hay saldos voluntarios en el período |
| `PROFIT_DISTRIBUTION_NOT_FOUND` | 404 | Distribución inexistente |
| `PROFIT_DISTRIBUTION_MISMATCH` | 500 | El reparto calculado no coincide con el total |
| `COVERAGE_NOT_FOUND` | 404 | Plan de seguro inexistente |
| `COVERAGE_INACTIVE` | 409 | Plan de seguro inactivo |
| `COVERAGE_VERSION_NOT_FOUND` | 404 | Versión de plan inexistente |
| `COVERAGE_VERSION_NOT_EFFECTIVE` | 422 | Versión no vigente para la fecha |
| `COVERAGE_EFFECTIVE_DATE_INVALID` | 422 | Nueva versión sin fecha posterior |
| `POLICY_NOT_FOUND` | 404 | Póliza inexistente para el socio |
| `POLICY_NOT_ACTIVE` | 422 | Póliza no vigente en la fecha del siniestro |
| `POLICY_DATES_INVALID` | 422 | Fechas de póliza incoherentes |
| `POLICY_STATUS_TRANSITION_INVALID` | 409 | Transición de póliza no permitida |
| `DUPLICATE_ACTIVE_POLICY` | 409 | Póliza activa duplicada para el plan |
| `COVERAGE_LIMIT_NOT_CONFIGURED` | 422 | Plan sin monto de cobertura |
| `BENEFICIARY_NOT_FOUND` | 404 | Beneficiario inexistente o ajeno |
| `BENEFICIARY_INACTIVE` | 409 | Beneficiario dado de baja |
| `BENEFICIARY_ALLOCATION_EXCEEDED` | 422 | Suma de porcentajes > 100% |
| `BENEFICIARY_NAME_REQUIRED` | 422 | Nombre de beneficiario incompleto |
| `CLAIM_NOT_FOUND` | 404 | Reclamo inexistente |
| `CLAIM_EXCEEDS_COVERAGE` | 422 | Monto supera la cobertura disponible |
| `CLAIM_NOT_APPROVED` | 409 | Solo se liquida un reclamo aprobado |
| `CLAIM_EVALUATION_REQUIRED` | 409 | Falta evaluación antes de aprobar |
| `CLAIM_APPROVAL_REQUIRED` | 409 | Falta comando de aprobación |
| `CLAIM_STATUS_TRANSITION_INVALID` | 409 | Transición de reclamo no permitida |
| `CLAIM_REPORTED_BEFORE_EVENT` | 422 | Reporte anterior al siniestro |
| `APPROVED_AMOUNT_REQUIRED` | 422 | Falta monto aprobado |
| `APPROVED_AMOUNT_EXCEEDS_REQUESTED` | 422 | Monto aprobado mayor al solicitado |
| `CLAIM_AMOUNT_REQUIRED` | 422 | Reclamo sin monto aprobado |
| `RESET_TOKEN_USED` | 422 | El token temporal de recuperación ya fue usado |
| `RESET_TOKEN_EXPIRED` | 422 | El token temporal de recuperación expiró |
| `RESET_TOKEN_LOCKED` | 422 | El token temporal superó los intentos permitidos |
| `INVALID_RESET_TOKEN` | 422 | Token temporal de recuperación inválido |
| `INVALID_CURRENT_PASSWORD` | 422 | La contraseña actual no es correcta |
| `PASSWORD_UNCHANGED` | 422 | La nueva contraseña es igual a la actual |
| `REFRESH_TOKEN_REQUIRED` | 401 | Falta el refresh token |
| `INVALID_REFRESH_TOKEN` | 401 | Refresh token inexistente o no válido |
| `REFRESH_TOKEN_EXPIRED` | 401 | Refresh token expirado |
| `NOTIFICATION_NOT_FOUND` | 404 | Notificación inexistente |
| `MEMBER_NOT_LINKED` | 403 | El usuario no tiene un socio vinculado |
| `RATE_LIMIT_EXCEEDED` | 429 | Demasiadas peticiones |
| `ROUTE_NOT_FOUND` | 404 | Ruta inexistente |
| `INTERNAL_ERROR` | 500 | Error no operacional |

## Persistencia relevante

| Dominio | Tablas reales |
|---|---|
| Identidad | `auth.users`, `auth.password_credentials`, `auth.sessions`, `auth.login_attempts` |
| Sesiones y recuperación | `auth.refresh_tokens` (rotación por familia), `auth.recovery_challenges` (reset de contraseña) |
| MFA y passkeys (opcional) | `auth.mfa_factors`, `auth.passkey_credentials`, `auth.webauthn_challenges` |
| Notificaciones | `notifications.member_notifications`, `notifications.member_preferences` |
| RBAC | `auth.roles`, `auth.permissions`, `auth.role_permissions`, `auth.user_role_assignments` |
| Personas y padrón | `core.persons`, `core.person_contacts`, `core.members`, `core.member_status_events` |
| Documentos del socio | `core.member_documents`, `documents.files` |
| Resumen del socio | `savings.member_savings_accounts`, `savings.contribution_dues`, `savings.savings_entries`, `credit.loans`, `credit.loan_installments`, `insurance.member_coverages` |
| Crédito | `credit.credit_products`, `credit.credit_policy_versions`, `credit.eligibility_evaluations`, `credit.loan_applications`, `credit.application_status_events`, `credit.application_decisions`, `credit.application_recommendations`, `credit.application_document_requests`, `credit.application_documents`, `credit.application_guarantors`, `credit.loans`, `credit.loan_installments`, `credit.interest_accruals` |
| Desembolsos y pagos de crédito | `finance.disbursements`, `finance.payment_receipts`, `finance.payment_allocations`, `finance.journal_entries`, `finance.journal_lines` |
| Seguro | `insurance.programs`, `insurance.program_versions`, `insurance.member_coverages`, `insurance.premium_obligations`, `insurance.beneficiaries`, `insurance.benefit_claims`, `insurance.claim_status_events`, `insurance.claim_documents`, `insurance.claim_payouts`, `core.persons` (PII cifrada), `finance.disbursements`, `finance.journal_entries`, `finance.journal_lines` |
| Aportaciones | `savings.contribution_plans`, `savings.member_savings_accounts` (`account_type`), `savings.contribution_dues`, `savings.savings_entries`, `finance.payment_receipts`, `finance.payment_allocations` |
| Fondo voluntario | `savings.member_savings_accounts` (`voluntary_credit_fund`), `savings.savings_entries` (`value_date`), `finance.payment_receipts`, `finance.journal_entries`, `finance.journal_lines`, `LOAN-VOLUNTARY` |
| Rendimientos | `finance.profit_distribution_batches`, `finance.profit_distribution_allocations`, `finance.payment_receipts`, `savings.savings_entries`, `finance.journal_entries`, `finance.journal_lines`, `LOAN-PROFIT-DIST` |
| Tesorería y libro mayor | `finance.funds`, `finance.ledger_accounts`, `finance.cash_accounts`, `finance.journal_entries`, `finance.journal_lines`, `finance.period_closings` |
| Idempotencia financiera | `audit.idempotency_requests`, `finance.payment_receipts.idempotency_key_hmac` |
| Organización | `core.associations` |
| Configuración | `core.configuration`, `savings.contribution_plans`, `governance.fine_policies`, `auth.security_policies` |
| Dashboard | consultas agregadas a `core.members`, `savings.*`, `finance.*`, `credit.*`, `insurance.*`, `audit.audit_events` y `governance.activities` |
| Auditoría | `audit.audit_events` (no existe `audit.audit_logs`); consulta paginada con filtros |
| Reportes | consultas agregadas a `finance.*`, `credit.*`, `savings.*`, `insurance.*`, `governance.*` y `core.*` |

## Notas de seguridad

- PII cifrada con AES-256-GCM; búsquedas ciegas con HMAC-SHA256.
- Permisos efectivos calculados desde la base; el frontend solo los muestra.
- Rate limit global y específico en auth.
- Refresh token opaco con HMAC, rotación estricta y revocación de familia ante reuso.
- Recuperación de contraseña con token temporal de un solo uso, expiración corta y revocación global de sesiones.
- Errores uniformes con `code`, `detail`, `errors`, `traceId` y `message`.

## Documentos del socio

| Método | Ruta | Permiso | Descripción |
|---|---|---|---|
| `POST` | `/api/v1/members/{memberId}/documents` | `members.manage` | Registra un documento en base64, calcula SHA-256 y lo vincula al expediente. |
| `GET` | `/api/v1/members/{memberId}/documents/{documentId}/download` | `members.manage` o `members.read` | Descarga el archivo físico del expediente. |

Cuerpo del alta:

```json
{
  "documentType": "cedula | solicitud_ingreso | contrato | certificado_aporte | otro",
  "fileName": "cedula.pdf",
  "contentType": "application/pdf | image/jpeg | image/png | image/webp | text/plain",
  "contentBase64": "<archivo codificado sin prefijo data:>"
}
```

Reglas:

- Tamaño máximo: 700 KB.
- El archivo se guarda en `storage/member-documents` o en `MEMBER_DOCUMENTS_DIR`.
- El metadato queda en `documents.files` y `core.member_documents`.
- Se audita `member.document_uploaded`.
- La ficha del socio devuelve el listado de documentos y la interfaz muestra además los comprobantes generados.
- El Portal de Socios no fue modificado.
