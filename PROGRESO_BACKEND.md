# PROGRESO_BACKEND — ASOCIA API

> **Memoria de trabajo.** Al retomar la sesión, leer este archivo primero y continuar
> por el **Siguiente Paso Exacto**. Cada micro-tarea completada se marca `[x]`.
>
> **Última actualización:** 2026-12-04 · **Punto 19 completado y verificado en `app_dev` (cuentas separadas, fondo voluntario, rendimientos y auditoría)**

---

## 0. Ubicación y entorno

- **Frontend:** `C:\Users\user\Documents\Caja de Ahorro\asocia` (React 19 + Vite).
- **Backend:** `C:\Users\user\Documents\Caja de Ahorro\backend` (hermano de `asocia`).
- **Node:** >= 20. Dependencias instaladas (`node_modules` incluye `pg`, `tsx`, `typeorm`).
- **BD real:** `app_dev` en PostgreSQL remoto (`157.151.143.64`), accesible por el túnel SSH:
  `ssh -i <clave> -N -L 15432:127.0.0.1:5432 opc@157.151.143.64`
  → **conectar a `127.0.0.1:15432`**.
  ⚠️ El `localhost:5432` de esta máquina es **otro** PostgreSQL (PG10) sin `app_dev`.
- **Credenciales:** `app_user` / `oracle2002@` / `app_dev` (verificadas).
- **Estado de la BD:** esquema completo con **92 tablas** y datos sembrados:
  1 asociación, personas/socios/usuarios demo, 10 roles, 28 permisos y sus
  mappings. Existen 4 fondos, cuentas contables (incluye `SAV-CERTIFICATE`,
  `LOAN-VOLUNTARY` y `LOAN-PROFIT-DIST`), 4 cajas y plan de aportación. Las
  sesiones y auditoría se generan en cada login.

---

## Estado actual (cierre de Fase 1)

- [x] **92 entidades TypeORM** en `src/entities/<esquema>/`, 14 enums PostgreSQL y 201 relaciones.
- [x] Todas registradas en `src/entities/index.ts` y `AppDataSource`; `synchronize:false`.
- [x] Auth real contra `auth.users`, `auth.password_credentials`, `auth.sessions`,
  `auth.roles`, `auth.permissions`, `auth.role_permissions` y `auth.user_role_assignments`.
- [x] Registro transaccional: persona, contacto cifrado, socio, usuario, credencial y rol `member`.
- [x] Login con bcrypt, bloqueo por intentos fallidos, `auth.login_attempts` y sesión en `auth.sessions`.
- [x] JWT con `sid`; `authenticateJwt` valida que la sesión siga activa.
- [x] `forgot-password` responde 204 sin revelar si el correo existe.
- [x] Logout revoca la sesión; el token usado devuelve `401 SESSION_REVOKED`.
- [x] Auditoría en `audit.audit_events` (no `audit.audit_logs`), con HMAC de IP y hash de user-agent.
- [x] PII cifrada con AES-256-GCM y búsquedas ciegas con HMAC-SHA256 (`src/utils/crypto.ts`).
- [x] RBAC: `requirePermission`, `requireAnyPermission` y `requireSelfOrPermission`;
  el rol `admin` es comodín y la autorización por objeto compara `userId`/`memberId`.
- [x] Seed idempotente: asociación, 10 roles, **28 permisos**, admin/socio/tesorero.
- [x] `npm run typecheck` sin errores.
- [x] E2E de auth en puerto limpio 4001: health, login, me, logout y revocación.
- [x] **Punto 11:** aportaciones, fondos, tesorería y libro mayor con transacciones
  atómicas, idempotencia, autorización por objeto y auditoría.
- [x] **Punto 12:** crédito completo (políticas versionadas, elegibilidad,
  solicitudes, desembolsos, pagos y devengos), con transacciones atómicas,
  idempotencia, acceso propio vs ajeno y auditoría.
- [x] **Punto 13:** seguro completo (planes/coberturas versionados, pólizas por
  socio, beneficiarios con PII cifrada, reclamos y liquidaciones), con
  transacciones atómicas, idempotencia, acceso propio vs ajeno y auditoría.
- [x] **Punto 14:** gobernanza completa (actividades, reuniones, convocatoria,
  asistencia, justificaciones y multas), con cierre de reunión, generación
  idempotente de multas, pago atómico al fondo `fine` y auditoría.
- [x] **Punto 15:** notificaciones personales, reportes consolidados reales y
  consulta paginada/filtrable de `audit.audit_events`, con RBAC y acceso propio.
- [x] **Punto 16:** refresh token rotativo con detección de reuso, cambio de
  contraseña autenticado y restablecimiento con token temporal de
  `forgot-password`, todo auditado.

---

## FASE 1 — Inspección de BD, Frontend y Configuración Base

- [x] **1.1** `.env` con `DB_DATABASE=app_dev`, `DB_PORT=15432`; `synchronize:false`.
- [x] **1.2** Inventario: 10 esquemas de negocio + `public`, 89 tablas, 865 columnas, 92 columnas PK, 106 FKs, 74 valores de enum.
- [x] **1.3** Análisis del frontend: contrato auth, roles/permisos, dominios y cálculos.
- [x] **1.4** Plan de micro-tareas documentado.

### 1.2 Inventario real de la BD `app_dev`

**Esquemas (10):** `audit`, `auth`, `core`, `credit`, `documents`, `finance`,
`governance`, `insurance`, `notifications`, `savings`.

| Esquema | Tablas | Rol |
|---|---|---|
| `auth` (16) | `users`, `password_credentials`, `sessions`, `refresh_tokens`, `jwt_revocations`, `login_attempts`, `roles`, `permissions`, `role_permissions`, `user_role_assignments`, `security_policies`, `mfa_factors`, `passkey_credentials`, `external_identities`, `recovery_challenges`, `webauthn_challenges` | Identidad, sesiones, RBAC |
| `core` (7) | `associations`, `persons`, `person_contacts`, `members`, `member_status_events`, `member_documents`, `privacy_consents` | Asociación, personas, padrón |
| `savings` (5) | `contribution_plans`, `member_savings_accounts`, `contribution_dues`, `contribution_miss_events`, `savings_entries` | Aportaciones |
| `finance` (13) | `funds`, `ledger_accounts`, `cash_accounts`, `journal_entries`, `journal_lines`, `payment_receipts`, `payment_allocations`, `disbursements`, `expense_requests`, `period_closings`, `reconciliations`, `reconciliation_lines` | Libro mayor y tesorería |
| `credit` (14) | `credit_products`, `credit_policy_versions`, `eligibility_evaluations`, `loan_applications`, `application_status_events`, `application_decisions`, `application_recommendations`, `application_document_requests`, `application_documents`, `application_guarantors`, `loans`, `loan_installments`, `interest_accruals`, `loan_restructures` | Crédito |
| `insurance` (10) | `programs`, `program_versions`, `member_coverages`, `premium_obligations`, `covered_loans`, `beneficiaries`, `benefit_claims`, `claim_status_events`, `claim_documents`, `claim_payouts` | Seguro |
| `governance` (17) | `meetings`, `meeting_invitees`, `meeting_responses`, `attendance_records`, `meeting_justifications`, `meeting_minutes`, `meeting_agreements`, `meeting_documents`, `fines`, `fine_policies`, `activities`, `activity_assignees`, `announcements`, `announcement_reads`, `board_terms`, `board_assignments` | Gobernanza |
| `documents` (2) | `files`, `file_access_grants` | Archivos |
| `notifications` (2) | `member_notifications`, `member_preferences` | Avisos |
| `audit` (5) | `audit_events`, `security_events`, `sensitive_access_log`, `idempotency_requests`, `outbox_events` | Auditoría |

**Enums PostgreSQL (schema.type):**

- `auth.user_status`: invited, active, locked, disabled
- `auth.session_status`: active, revoked, expired
- `auth.refresh_status`: active, rotated, revoked, reused, expired
- `core.member_status`: active, warning, suspended, withdrawn, deceased
- `savings.due_status`: pending, partial, paid, overdue, waived, cancelled
- `credit.application_status`: draft, submitted, documents_required, evaluating, recommended, approved, rejected, disbursement_pending, active, closed, cancelled
- `credit.installment_status`: pending, partial, paid, overdue, waived
- `credit.loan_status`: pending_disbursement, active, overdue, settled, cancelled, written_off
- `finance.journal_status`: draft, posted, reversed
- `finance.payment_status`: pending_verification, confirmed, rejected, reversed
- `governance.fine_status`: proposed, pending_approval, approved, waived, paid, cancelled
- `governance.meeting_status`: draft, published, completed, cancelled
- `insurance.claim_status`: submitted, verifying, evaluating, approved, rejected, paid, cancelled
- `insurance.coverage_status`: pending, active, expired, lapsed, cancelled

**Claves y convenciones observadas:**

- PK `uuid` con `gen_random_uuid()`; PK compuestas en `auth.role_permissions`,
  `governance.activity_assignees`, `governance.announcement_reads`.
- Códigos legibles: `core.members.member_code` (`AS-###`), `credit.loans.loan_number`
  (`CR-###`), `credit.loan_applications.application_code` (`SOL-CR-###`),
  `finance.payment_receipts.receipt_number`.
- Dinero `numeric(18,2)`; porcentajes `numeric(12,6)` / `numeric(9,6)`.
- Fechas `date` para negocio y `timestamptz` para eventos.
- Multi-tenant por `association_id`.
- `version` (optimistic locking) en `core.members`, `credit.loan_applications`,
  `credit.loans`, `savings.contribution_dues`.
- Auditoría append-only en `audit.audit_events`; idempotencia en `audit.idempotency_requests`.
- PII cifrada (`bytea`) y columnas `*_hmac`; no guardar texto plano.

### 1.3 Contrato que espera el frontend

| Método | Ruta real | Body | Respuesta |
|---|---|---|---|
| POST | `/api/v1/auth/login` | `{ email, password }` | `{ accessToken, user:{ id, name, email, ... } }` |
| POST | `/api/v1/auth/register` | `{ name, email, password }` | igual |
| POST | `/api/v1/auth/forgot-password` | `{ email }` | `204` |

- El frontend lee errores de `message`; el backend lo expone como alias de `detail`.
- Validación: nombre >= 2, email válido, password >= 8 con letra + número.
- Roles/permisos: 9 roles y **25 permisos** en `src/config/permissions.ts`.

---

## FASE 2 — Mapeo de Entidades TypeORM (por Esquemas)

- [x] **2.1** Entidades `src/entities/<esquema>/<Tabla>.ts` para las 89 tablas.
- [x] **2.2** Enums TS en `src/entities/enums.ts` con `enumName` `schema.type`.
- [x] **2.3** Todas registradas en `src/entities/index.ts` y `AppDataSource`.
- [x] **2.4** Sustituidas las entidades obsoletas `core/User.ts` y `audit/AuditLog.ts`.
- [x] **2.5** `npm run typecheck` sin errores.

## FASE 3 — Servicios, JWT y Lógica de Negocio

- [x] **3.1** Auth real contra `auth.users`, `auth.password_credentials`, sesiones, roles y permisos.
- [x] **3.2a** Seed de asociación, 9 roles, 25 permisos y usuarios admin/socio/tesorero.
- [ ] **3.2b** Seed de fondos, plan de aportación, producto de crédito y póliza de seguro.
  → fondos, 13 cuentas contables, 4 cajas y plan `STANDARD` completados en el Punto 11;
  faltan producto de crédito y póliza de seguro inicial.
- [ ] **3.3** Servicios de negocio: members, savings, finance/treasury, credit, insurance,
  governance, notifications, audit y reports.
  → members, savings, finance/treasury, credit, insurance y governance completados;
  notifications, consulta de auditoría y reports completados en el Punto 15.

## FASE 4 — Controladores, Rutas y Pruebas

- [x] **4.1a** Controllers/rutas de `health` y `auth` (registro, login, forgot-password, me, logout).
- [ ] **4.1b** Controllers/rutas de los módulos de negocio.
  → `credit` completado en el Punto 12, `insurance` en el Punto 13,
  `governance` en el Punto 14, y `notifications`, `reports` y consulta de
  auditoría en el Punto 15. Refresh y contraseñas completados en el Punto 16.
- [x] **4.2** E2E de auth en puerto limpio 4001 contra `app_dev` (health, login, me, logout y revocación).
- [x] **4.3** Swagger y documentación de auth actualizados.

---

## Cierre de Fase 1 — puntos 5, 6 y 7

- [x] **5. Documentación actualizada al modelo real**
  `PROGRESO_BACKEND.md`, `README.md` y `docs/api.md` describen `app_dev` en 15432,
  89 entidades, 25 permisos, `audit.audit_events`, nombre mínimo de 2 caracteres,
  `forgot-password` y revocación de sesión.
- [x] **6. Migración obsoleta neutralizada**
  `1760000000000-InitialSchema.ts` movida a `src/migrations_legacy/`; el glob de
  `AppDataSource` solo carga `src/migrations/*.ts|*.js`. También se eliminaron sus
  artefactos compilados de `dist/migrations/`. No se ejecutará contra `app_dev`.
- [x] **7. Pruebas E2E de auth en puerto limpio**
  Servidor en `127.0.0.1:4001` contra `127.0.0.1:15432`:
  - `GET /api/v1/health` → 200, `status=ok`
  - `POST /api/v1/auth/login` (admin del seed) → 200, rol `admin`, token presente
  - `GET /api/v1/auth/me` → 200, `admin@asocia.local`
  - `POST /api/v1/auth/logout` → 204
  - `GET /api/v1/auth/me` con token revocado → 401 `SESSION_REVOKED`

---

## Punto 8 — RBAC y autorización por objeto

- [x] **8.1** Roles y permisos efectivos se cargan desde la BD
  (`auth.user_role_assignments` → `auth.roles` → `auth.role_permissions` → `auth.permissions`),
  filtrados por la asociación del token (`aid`) y cacheados por request en `req.authz`.
- [x] **8.2** `requirePermission(...permissions)` exige todos los permisos indicados.
- [x] **8.3** `requireAnyPermission(...permissions)` exige al menos uno.
- [x] **8.4** El rol `admin` es comodín: pasa aunque el permiso no esté asignado
  explícitamente en `auth.role_permissions`.
- [x] **8.5** `requireSelfOrPermission(permission, options)` permite el acceso propio por
  `userId` o `memberId`; el `memberId` se resuelve con
  `auth.users.person_id` → `core.members.person_id`.
- [x] **8.6** Los rechazos usan `403 { code: "FORBIDDEN", detail, message }` mediante
  `AppError` + `errorHandler`.
- [x] **8.7** Rutas de verificación en `modules/admin`:
  - `GET /api/v1/admin/access-check` → requiere `treasury.read`.
  - `GET /api/v1/admin/members/:memberId/access-check` → propio o `members.manage`.
- [x] **8.8** Prueba real contra `app_dev`:
  - admin en `/admin/access-check` → **200** (comodín, aunque no tenga `treasury.read`).
  - socio `member` en `/admin/access-check` → **403 `FORBIDDEN`**.
  - socio en su propio `memberId` → **200**; en un `memberId` ajeno → **403**.
  - admin sobre el `memberId` de otro socio → **200**.
- [x] **8.9** `npm run typecheck` sin errores.

---

## Punto 9 — Organización, Configuración, Roles/Permisos y Dashboard

- [x] **9.1** Módulo `modules/organization`:
  - `GET /api/v1/organizations/current` (autenticado).
  - `PATCH /api/v1/organizations/current` (`members.manage`), audita `organization.updated`.
  - `GET /api/v1/organizations/current/settings` (autenticado).
  - `PATCH /api/v1/organizations/current/settings` (`members.manage` o `savings.collect`),
    audita `organization.settings_updated`.
- [x] **9.2** Configuración persistida en tablas reales, sin alterar el DDL:
  `savings.contribution_plans`, `governance.fine_policies` y `auth.security_policies`.
  Si no existe configuración activa, el `PATCH` crea la fila inicial dentro de una
  transacción; el `GET` devuelve `null` por sección y valores `defaults` sugeridos.
- [x] **9.3** Módulo `modules/roles`:
  - `GET /api/v1/roles` → 9 roles con permisos y usuarios activos.
  - `GET /api/v1/permissions` → 25 permisos de `auth.permissions`.
  - `GET /api/v1/members/:memberId/roles` y `PUT .../roles` (`members.manage`).
  - El reemplazo de roles revoca asignaciones activas y crea las nuevas en una
    transacción; valida roles desconocidos, exige `admin` para tocar `admin` y
    protege al último administrador. Audita `auth.member_roles_updated`.
- [x] **9.4** Módulo `modules/dashboard`:
  - `GET /api/v1/dashboard/summary?period=YYYY-MM` con indicadores reales de
    `core.members`, `savings.*`, `finance.*`, `credit.*`, `insurance.*`, alertas y
    actividad reciente (`audit.audit_events` + `governance.activities`).
  - Protegido con `requireAnyPermission(...)` para perfiles administrativos; un
    socio con solo `member.own`/permisos de lectura recibe `403 FORBIDDEN`.
- [x] **9.5** Rutas registradas en `src/app.ts` bajo `/api/v1/...` y etiquetas
  `Organization`, `Roles` y `Dashboard` añadidas a Swagger.
- [x] **9.6** Documentación de los nuevos endpoints en `docs/api.md`.
- [x] **9.7** Pruebas HTTP reales con servidor temporal en `127.0.0.1:4155`
  contra `127.0.0.1:15432` (`app_dev`): **13/13 endpoints administrativos → 200 OK**
  y **2/2 pruebas negativas → 403 `FORBIDDEN`**. Servidor temporal detenido.
- [x] **9.8** Auditoría verificada en `audit.audit_events`:
  `organization.updated`, `organization.settings_updated` y
  `auth.member_roles_updated` con `outcome=success`.
- [x] **9.9** `npm run typecheck` sin errores.

---

## Punto 10 — Módulo de Socios y estados de membresía

- [x] **10.1** Módulo `modules/members` con controlador, servicio, esquemas zod y rutas.
- [x] **10.2** `GET /api/v1/members`: listado paginado (`page`, `limit`) y filtrado por
  `status`, `search` (nombre, código `AS-###`, identificación, correo o teléfono
  mediante HMAC) y `sort`. Requiere `members.manage`.
- [x] **10.3** `GET /api/v1/members/:memberId`: ficha con persona, identificación y
  contactos descifrados, resumen de membresía, ahorro/crédito/seguro, documentos e
  historial de estados. Acceso propio o `members.manage` mediante
  `requireSelfOrPermission`; un socio no puede consultar a otro (`403 FORBIDDEN`).
- [x] **10.4** `GET /api/v1/members/me`: atajo al socio vinculado al usuario con
  `member.own` o `members.manage`.
- [x] **10.5** `POST /api/v1/members`: alta transaccional que vincula o crea persona,
  cifra identificación/contactos con AES-256-GCM, indexa HMAC-SHA256, genera código
  único `AS-###` con bloqueo de asociación, registra estado inicial y primer evento
  en `core.member_status_events`. Valida duplicados por identificación, correo y persona.
- [x] **10.6** `PATCH /api/v1/members/:memberId`: actualización de persona y contactos
  con control optimista (`version`), sin permitir editar saldos, contadores, código ni
  estado. Audita `member.updated` con snapshots sin PII en claro.
- [x] **10.7** `PATCH /api/v1/members/:memberId/status`: transiciones validadas,
  motivo obligatorio, fecha efectiva, nota y faltas al momento de la decisión; escribe
  `core.member_status_events` y audita `member.status_changed`.
- [x] **10.8** Rutas registradas en `src/app.ts` junto al router existente de
  `/members/:memberId/roles`; etiqueta `Members` añadida a Swagger y endpoints
  documentados en `docs/api.md`.
- [x] **10.9** Pruebas HTTP reales con servidor temporal en `127.0.0.1:4187` contra
  `127.0.0.1:15432` (`app_dev`): **53/53 comprobaciones correctas**, incluyendo
  listado/filtros/búsquedas, detalle propio `200` vs ajeno `403`, alta `201`,
  actualización, conflicto de versión, cambio de estado, transición inválida `422`,
  duplicados `409` y convivencia con `/members/:memberId/roles`.
- [x] **10.10** Auditoría verificada en `audit.audit_events` (`member.created`,
  `member.updated`, `member.status_changed`) y 3 eventos en
  `core.member_status_events` para el socio de prueba.
- [x] **10.11** Base restaurada tras la prueba: se eliminaron socio, persona, contactos,
  eventos de estado, eventos de auditoría, sesiones e intentos de login generados;
  quedan los 3 socios originales del seed. Servidor temporal detenido.
- [x] **10.12** `npm run typecheck` sin errores.

---

## Punto 11 — Aportaciones, Fondos, Tesorería y Libro Mayor

- [x] **11.1** Núcleo financiero compartido en `modules/finance`:
  - `finance.constants.ts`: fondos, tipos de movimiento, métodos de pago, períodos,
    montos en centavos (`moneyToCents`/`centsToMoney`).
  - `ledger.service.ts`: bloqueo de asociación/fondo, cuentas por fondo, saldos de
    caja, flujo del período, secuencias de asiento/comprobante, asientos
    balanceados, cierre de período, saldo de socio e idempotencia.
  - `finance.bootstrap.ts`: catálogo idempotente de 4 fondos, 13 cuentas contables,
    4 cajas y plan `STANDARD`.
- [x] **11.2** Seed actualizado (`npm run seed`): garantiza fondos `savings`,
  `insurance`, `loan` y `fine`; cuentas `*-CASH`, `*-INCOME`, `*-EXPENSE` y
  `SAV-MEMBER`; cajas principales; plan de aportación activo si falta.
- [x] **11.3** Módulo `modules/savings` con controlador, servicio, esquemas zod y rutas.
  - `GET /api/v1/savings/obligations?period=&status=&memberId=&page=&limit=`
    (`savings.read` o `treasury.read`; el socio solo ve lo propio).
  - `GET /api/v1/savings/members/:memberId` y `.../statement` con
    `requireSelfOrPermission` (propio o `treasury.read`).
  - `GET /api/v1/savings/contributions/:contributionId/receipt` (propio o
    `treasury.read`).
  - `POST /api/v1/savings/contributions` (`savings.collect`, `Idempotency-Key`).
  - `POST /api/v1/savings/contributions/:contributionId/reverse` (`savings.collect`).
- [x] **11.4** Registro de aportaciones en una transacción: plan activo, cuenta y
  obligación bajo demanda, validación del pendiente, asiento (débito caja /
  crédito ahorros), comprobante, imputación, movimiento de ahorro, actualización
  de la obligación, idempotencia y auditoría.
- [x] **11.5** Reverso de aportación sin borrado: comprobante `reversed`, asiento
  inverso con `reversal_of_id`, movimiento negativo de ahorro, recálculo de la
  obligación y auditoría; valida caja y saldo del socio.
- [x] **11.6** Módulo `modules/treasury`:
  - `GET /api/v1/funds` (`treasury.read`): saldos de caja, neto contable, cuentas,
    pasivo de socios y movimientos.
  - `GET /api/v1/funds/:fund/movements` (`treasury.read`): asientos con líneas y
    resumen de ingresos/egresos.
  - `GET /api/v1/treasury/summary?period=` (`treasury.read`): saldo inicial,
    ingresos, egresos, cierre y estado de período por fondo.
  - `POST /api/v1/treasury/movements` (`savings.collect` + `treasury.read`):
    depósitos, retiros, ingresos y egresos transaccionales; con `memberId` en
    `savings` crea comprobante y movimiento de ahorro.
  - `GET /api/v1/ledger/entries` y `GET /api/v1/ledger/entries/:entryId`
    (`treasury.read`): libro mayor general con filtros.
- [x] **11.7** Validaciones: montos positivos (centavos), período `YYYY-MM`,
  estados de socio (`withdrawn`/`deceased` rechazados), obligaciones
  `waived`/`cancelled`, período cerrado, caja suficiente
  (`INSUFFICIENT_FUNDS`) y saldo de socio suficiente
  (`INSUFFICIENT_MEMBER_BALANCE`). Los rechazos no dejan asientos.
- [x] **11.8** Idempotencia en `audit.idempotency_requests`: replay con el mismo
  cuerpo devuelve `200` y el mismo recurso; cuerpo distinto
  `409 IDEMPOTENCY_KEY_REUSED`.
- [x] **11.9** Auditoría en `audit.audit_events`: `savings.contribution_recorded`,
  `savings.contribution_reversed` y `treasury.movement_recorded`.
- [x] **11.10** Rutas registradas en `src/app.ts`; etiquetas `Savings`, `Treasury`
  y `Ledger` añadidas a Swagger; sección completa en `docs/api.md`.
- [x] **11.11** Pruebas HTTP reales en `127.0.0.1:4199` contra `127.0.0.1:15432`
  (`app_dev`): **120/120 comprobaciones correctas**, incluyendo consulta de
  fondos/saldos, dos aportaciones, replay idempotente, impacto y cuadre del
  libro mayor, extracto propio `200` vs ajeno `403`, aportación mayor al
  pendiente `422`, retiro mayor al saldo `422 INSUFFICIENT_MEMBER_BALANCE`,
  egreso mayor a caja `422 INSUFFICIENT_FUNDS`, movimientos de tesorería,
  reverso y su duplicado `409`, y verificación directa de invariantes.
- [x] **11.12** Base restaurada tras la prueba: sin movimientos, asientos,
  comprobantes, obligaciones, cuentas de ahorro ni idempotencia de prueba;
  auditoría, sesiones e intentos al baseline. Se conserva el catálogo base de
  4 fondos, 13 cuentas, 4 cajas y 1 plan. Servidor temporal detenido.
- [x] **11.13** `npm run typecheck` sin errores.

---

## Punto 12 — Módulo de Crédito

- [x] **12.1** Núcleo `modules/credit` con:
  - `credit.constants.ts`: métodos de amortización, tasas, frecuencias, cuentas
    `LOAN-RECEIVABLE`/`LOAN-INT-RECV`, fechas y cálculo de cuotas en centavos.
  - `credit.schema.ts`: validación zod de políticas, elegibilidad, solicitudes,
    recomendaciones, decisiones, desembolsos, pagos y devengos.
  - `credit.service.ts`: reglas de negocio y transacciones.
  - `credit.controller.ts` y `credit.routes.ts`: routers `credit` y `loans`.
- [x] **12.2** Políticas y productos versionados en las tablas reales:
  - `GET /api/v1/credit/policies` y `GET /api/v1/credit/settings`.
  - `POST /api/v1/credit/policies` crea producto + versión 1.
  - `PATCH /api/v1/credit/policies/:policyId` inserta una nueva versión y cierra
    la anterior con `effective_to`; los préstamos conservan su snapshot.
  - `PATCH /api/v1/credit/policies/:policyId/status` activa/desactiva el producto.
- [x] **12.3** Elegibilidad real en `POST /api/v1/credit/eligibility/evaluate`:
  antigüedad, estado activo, períodos de aportación pagados, pendientes, faltas,
  préstamos activos, mora/devengos vencidos, saldo de aportaciones, capacidad de
  pago, historial y límite final `min(maxAmount, límites)`. Devuelve razones
  estables y guarda `credit.eligibility_evaluations`.
- [x] **12.4** Solicitudes en `credit.loan_applications`:
  - `GET/POST /api/v1/credit/applications`, `GET/PATCH /:applicationId`.
  - Comandos `submit`, `request-documents`, `evaluate`, `recommendation` y
    `decision`; la aprobación exige recomendación previa y revalida elegibilidad.
  - Eventos en `credit.application_status_events`; edición optimista con
    `version`, conflicto `409 VERSION_CONFLICT`.
- [x] **12.5** Desembolso atómico con `dataSource.transaction` en
  `POST /api/v1/credit/applications/:applicationId/disburse`:
  - Revalida elegibilidad, estado del socio, monto aprobado, período y caja.
  - Crea `credit.loans`, `credit.loan_installments`, `finance.disbursements` y el
    asiento cuadrado **débito cartera / crédito caja**.
  - Métodos `french`, `constant_principal`, `simple_interest` y
    `outstanding_balance`; el cronograma suma exactamente el principal.
  - Idempotencia por `Idempotency-Key`; auditoría `credit.loan_disbursed`.
- [x] **12.6** Pagos y devengos:
  - `POST /api/v1/loans/:loanId/payments` (`loans.collect`): devenga interés
    vencido, valida deuda, imputa mora/interés/capital, actualiza saldos y cuotas,
    crea comprobante e imputaciones y asiento **caja / interés por cobrar /
    cartera**. Idempotente.
  - `POST /api/v1/loans/:loanId/accruals/simulate`: devengos idempotentes por
    préstamo/cuota/período y asiento **interés por cobrar / ingreso**.
  - `GET /api/v1/loans/:loanId`, `/schedule`, `/accruals`, `/receipts` y
    `GET /api/v1/credit/receipts/:receiptId`.
- [x] **12.7** Autorización por objeto con `requireSelfOrPermission`: el socio
  solo consulta sus propios préstamos, solicitudes, cronograma, devengos y
  comprobantes; un recurso ajeno responde `403 FORBIDDEN`. Tesorería, comité,
  responsable de créditos y administración acceden al padrón completo.
- [x] **12.8** Auditoría completa en `audit.audit_events`:
  `credit.policy_created`, `credit.policy_version_created`,
  `credit.policy_status_changed`, `credit.eligibility_evaluated`,
  `credit.application_created`, `credit.application_updated`,
  `credit.application_submitted`, `credit.documents_requested`,
  `credit.application_evaluated`, `credit.recommendation_recorded`,
  `credit.decision_recorded`, `credit.loan_disbursed`,
  `credit.interest_accrued` y `credit.loan_payment_recorded`.
- [x] **12.9** Rutas registradas en `src/app.ts` bajo `/api/v1/credit` y
  `/api/v1/loans`; etiquetas `Credit` y `Loans` añadidas a Swagger y sección
  completa en `docs/api.md`.
- [x] **12.10** Pruebas HTTP reales en `127.0.0.1:4321` contra
  `127.0.0.1:15432` (`app_dev`): **62/62 comprobaciones correctas**, incluyendo
  elegibilidad apto/no apto, solicitud, edición, aprobación, desembolso e
  idempotencia, caja 1000→900→910→860, libro mayor cuadrado, devengo de 1.92,
  pago de 10.00 con interés 1.92 + capital 8.08, comprobante, control de acceso
  200 vs 403, y auditoría de todas las operaciones.
- [x] **12.11** Base restaurada tras la prueba: sin productos, políticas,
  solicitudes, préstamos, cuotas, devengos, desembolsos, comprobantes,
  imputaciones, asientos, cuentas de crédito, aportaciones u obligaciones de
  prueba; 13 cuentas contables y auditoría/sesiones/intentos al baseline.
  Servidor temporal detenido.
- [x] **12.12** `npm run typecheck` sin errores.

---

## Punto 13 — Módulo de Seguro

- [x] **13.1** Módulo `modules/insurance` con `insurance.schema.ts`,
  `insurance.service.ts`, `insurance.controller.ts` y `insurance.routes.ts`.
- [x] **13.2** Planes y coberturas versionados sobre tablas reales:
  - `GET /api/v1/insurance/coverages` y `GET /:programId`.
  - `POST /api/v1/insurance/coverages` crea `insurance.programs` + versión 1.
  - `PATCH /:programId` crea una nueva versión y cierra la anterior.
  - `PATCH /:programId/status` activa/desactiva el plan.
  - `GET/PUT /api/v1/insurance/policy` conservan el contrato de póliza inicial.
- [x] **13.3** Pólizas por socio en `insurance.member_coverages`:
  - `GET/POST /api/v1/insurance/policies`,
    `GET /:policyId` y `PATCH /:policyId/status`.
  - Código `POL-YYYY-NNNNNN`, validación de plan activo, versión vigente, fechas,
    duplicidad de póliza activa y transiciones `pending→active`,
    `active→expired/lapsed/cancelled`.
  - La cobertura disponible se calcula como límite del plan menos reclamos
    `approved`/`paid`.
- [x] **13.4** Beneficiarios en `insurance.beneficiaries` + `core.persons`:
  - CRUD con `/api/v1/insurance/beneficiaries`; baja lógica con `valid_to`.
  - Suma estricta de porcentajes activos **≤ 100%**; si se omite el porcentaje se
    asigna el disponible. La respuesta informa total y completitud (100%).
  - Identificación cifrada con AES-256-GCM y HMAC-SHA256; la API solo devuelve
    `identityLast4` y nunca el número completo.
- [x] **13.5** Reclamos en `insurance.benefit_claims`:
  - `GET/POST /claims` y `GET /claims/:claimId`.
  - `POST /evaluate`, `/advance`, `/approve`, `/reject` y `/deliver`.
  - Número `SC-YYYY-NNNNNN`, eventos en `claim_status_events`,
    documentos opcionales en `claim_documents`.
  - Validaciones: póliza activa y vigente en la fecha del siniestro, versión del
    plan vigente, monto solicitado/aprobado ≤ cobertura disponible y aprobación
    previa a la liquidación.
- [x] **13.6** Liquidación atómica en `POST /claims/:claimId/deliver`:
  - Bloquea asociación, reclamo y fondo; revalida póliza, cobertura y caja.
  - Crea `finance.disbursements`, asiento cuadrado **débito `INS-EXPENSE` /
    crédito `INS-CASH`**, `insurance.claim_payouts`, evento `approved→paid` y
    auditoría. Acepta `Idempotency-Key` con replay `200` sin duplicar asientos.
- [x] **13.7** Autorización por objeto con `requireSelfOrPermission`:
  - El socio solo consulta sus pólizas, beneficiarios y reclamos; un recurso
    ajeno responde `403 FORBIDDEN`.
  - `insurance.collect`, `members.manage` y `admin` acceden al padrón completo.
- [x] **13.8** Auditoría en `audit.audit_events`:
  `insurance.coverage_created`, `insurance.coverage_version_created`,
  `insurance.coverage_status_changed`, `insurance.policy_created`,
  `insurance.policy_status_changed`, `insurance.beneficiary_created`,
  `insurance.beneficiary_updated`, `insurance.beneficiary_deleted`,
  `insurance.claim_created`, `insurance.claim_status_changed`,
  `insurance.claim_approved`, `insurance.claim_rejected` e
  `insurance.claim_paid`.
- [x] **13.9** Rutas registradas en `src/app.ts` bajo `/api/v1/insurance`;
  etiqueta `Insurance` añadida a Swagger y sección completa en `docs/api.md`.
- [x] **13.10** Pruebas HTTP reales en `127.0.0.1:4433` contra
  `127.0.0.1:15432` (`app_dev`): **109/109 comprobaciones correctas**,
  incluyendo plan y póliza, rechazo de suma de beneficiarios > 100%, PII cifrada,
  póliza pendiente/no vigente `422`, cobertura excedida `422`, flujo
  `submitted→verifying→evaluating→approved`, rechazo, liquidación con caja
  1000→700 y asiento cuadrado, replay idempotente, acceso propio `200` vs ajeno
  `403` y auditoría de todas las operaciones.
- [x] **13.11** Base restaurada tras la prueba: sin planes, versiones, pólizas,
  beneficiarios, reclamos, liquidaciones, asientos, desembolsos, idempotencia,
  personas adicionales ni caja en el fondo `insurance`; auditoría, sesiones e
  intentos de login al baseline. Servidor temporal detenido.
- [x] **13.12** `npm run typecheck` sin errores.

---

## Punto 14 — Módulo de Gobernanza

- [x] **14.1** Módulo `modules/governance` con `governance.schema.ts`,
  `governance.service.ts`, `governance.controller.ts` y `governance.routes.ts`.
- [x] **14.2** Actividades sobre `governance.activities` y
  `governance.activity_assignees`:
  - `GET/POST /api/v1/governance/activities`,
    `GET/PATCH /:activityId` y `POST /:activityId/status` (`note?`).
  - Creación/programación con fechas, prioridad, propietario y responsables;
    transiciones `pending → in_progress → completed` y cancelación controlada.
  - Auditoría `governance.activity_created`, `governance.activity_updated` y
    `governance.activity_status_changed`.
- [x] **14.3** Reuniones, convocatoria y respuestas:
  - `GET/POST /api/v1/governance/meetings`, `GET/PATCH /:meetingId`,
    `POST /:meetingId/publish`, `/cancel` y `/close`.
  - `GET /api/v1/meetings`, `GET /api/v1/meetings/:meetingId` y
    `POST /api/v1/meetings/:meetingId/responses`.
  - Estados `draft → published → completed` con cancelación; edición solo en
    borrador con `version`/`expectedUpdatedAt`; el cierre registra minuta,
    acuerdos y genera multas en la misma transacción.
  - Solo los invitados responden, con la reunión publicada y antes de
    `confirmationDeadline`; "confirmo" no crea asistencia.
- [x] **14.4** Asistencia en `governance.attendance_records`:
  - `GET/PUT/POST /api/v1/governance/meetings/:meetingId/attendance`.
  - Estados `present`, `absent`, `late` y `justified`; upsert por reunión/socio
    con la restricción única existente, sin duplicados.
  - Solo socios invitados; `justified` exige justificación aprobada
    (`422 JUSTIFICATION_NOT_APPROVED`).
- [x] **14.5** Justificaciones de inasistencia:
  - `GET/POST /api/v1/governance/justifications`,
    `GET /:justificationId` y `POST /:justificationId/review`.
  - El socio presenta la suya con `requireSelfOrPermission`; administración
    puede indicar `memberId`. Valida invitación, plazo configurable y evita
    duplicados pendientes/aprobados.
  - Aprobación: asistencia a `justified` y multa pendiente a `waived`; rechazo
    mantiene/deja la asistencia en `absent`.
- [x] **14.6** Políticas y multas:
  - `GET/PUT /api/v1/governance/fine-rules` sobre `governance.fine_policies`
    (versionado, `enabled`, monto, tipos obligatorios, días de justificación).
  - `GET /api/v1/fines` y `GET /api/v1/fines/:fineId` con alcance propio o
    administrativo.
  - `POST /api/v1/governance/meetings/:meetingId/fines/generate` idempotente por
    `(meeting_id, member_id)`; omite ausentes con justificación aprobada.
  - `POST /api/v1/fines/:fineId/approve`, `/exempt` y `/pay`.
- [x] **14.7** Pago de multa atómico en `dataSource.transaction`:
  - Bloquea asociación, multa y fondo `fine`; valida estado, pendiente y período.
  - Crea comprobante `fine_payment`, imputación con `fine_id` y asiento cuadrado
    **débito `FINE-CASH` / crédito `FINE-INCOME`**.
  - Soporta pagos parciales y `Idempotency-Key`; el replay devuelve `200` con el
    mismo comprobante y sin duplicar asientos. Una multa pagada no se exonera.
- [x] **14.8** Autorización por objeto y RBAC:
  - `requireSelfOrPermission` en justificaciones, multas y detalle de reunión
    para invitados; recurso ajeno `403 FORBIDDEN`.
  - Permisos aplicados: `governance.read`, `governance.manage`,
    `meetings.create`, `meetings.respond`, `attendance.record`,
    `fines.review`, `fines.approve` y `fines.collect`.
- [x] **14.9** Rutas registradas en `src/app.ts` bajo `/api/v1/governance`,
  `/api/v1/meetings` y `/api/v1/fines`; etiquetas `Governance`, `Meetings` y
  `Fines` añadidas a Swagger y sección completa en `docs/api.md`.
- [x] **14.10** Auditoría en `audit.audit_events` de actividades, reuniones,
  respuestas, asistencia, justificaciones, reglas, generación, aprobación,
  exoneración y pago de multas.
- [x] **14.11** Pruebas HTTP reales en `127.0.0.1:4491` contra
  `127.0.0.1:15432` (`app_dev`): **54/54 comprobaciones correctas**, incluyendo
  actividad y reprogramación, reunión borrador/publicada/cerrada, respuesta de
  invitado, asistencia masiva e individual sin duplicados, rechazo `422` de
  asistencia justificada sin aprobación, multa generada dos veces sin duplicar,
  justificación rechazada vs aprobada con exoneración, pago 5.00 con caja
  0→5 y asiento cuadrado, replay idempotente, multa ajena `403` y propia `200`.
- [x] **14.12** Base restaurada tras la prueba: gobernanza, comprobantes,
  imputaciones, asientos y líneas al baseline; política de multas original;
  caja `fine` en 0; auditoría, sesiones e intentos de login al baseline.
  Servidor temporal detenido.
- [x] **14.13** `npm run typecheck` sin errores.

---

## Punto 15 — Notificaciones, Reportes y Consulta de Auditoría

- [x] **15.1** Módulo `modules/notifications` con esquema, servicio, controlador y rutas:
  - `GET /api/v1/notifications?filter=all|unread|read&kind=&search=&page=&limit=`
  - `GET /api/v1/notifications/unread-count`
  - `PATCH /api/v1/notifications/:notificationId/read` (idempotente)
  - `POST /api/v1/notifications/read-all` (opcional `kind` y `memberId`)
- [x] **15.2** Alcance personal: el socio solo ve y marca sus notificaciones
  (`requireSelfOrPermission('members.manage')`); administración puede consultar
  otro `memberId`. Marcar una notificación ajena responde `403 FORBIDDEN`.
- [x] **15.3** Módulo `modules/reports` con datos reales de `app_dev`:
  - `GET /api/v1/reports` (catálogo) y `GET /api/v1/reports/:reportKey`.
  - Claves: `summary`, `fund-statement`, `loan-portfolio`, `contributions`,
    `insurance` y `governance`.
  - Filtros `period` o `from`/`to`; `format=json|csv`.
  - Saldos por fondo y cuentas, cartera por estado y mora por antigüedad,
    aportaciones por socio, primas/reclamos/liquidaciones, asistencia y multas.
- [x] **15.4** Exportación CSV con `Content-Disposition`, neutralización de
  fórmulas (`=`, `+`, `-`, `@`) y tabla normalizada por reporte.
- [x] **15.5** Módulo de consulta `modules/audit/audit.query.*`:
  - `GET /api/v1/audit/events` sobre `audit.audit_events`.
  - Filtros por acción (`eventType`/`action`), `entitySchema`, `entityTable`,
    `entityId`, `actorUserId`, `outcome`, búsqueda y rango `from`/`to`.
  - Paginación (`page`, `limit`, `sort`) y actor enriquecido desde
    `auth.users`/`core.persons`.
- [x] **15.6** RBAC: reportes y auditoría requieren `reports.view` o
  `members.manage`; el rol `admin` es comodín. Un socio recibe
  `403 FORBIDDEN` en ambos módulos.
- [x] **15.7** Rutas registradas en `src/app.ts` (`/notifications`, `/reports`,
  `/audit`); etiquetas `Notifications`, `Reports` y `Audit` en Swagger;
  sección completa en `docs/api.md`.
- [x] **15.8** Pruebas HTTP reales dentro del cierre conjunto: notificaciones
  (listar, filtros, contador, marcar leída idempotente, `read-all`, ajenas
  `403`, administración `200`), 6 reportes reales, CSV y tesorero `200` /
  socio `403`, y auditoría admin `200` vs member `403` con filtros.
- [x] **15.9** Base restaurada al baseline y servidor temporal detenido.

---

## Punto 16 — Refresh Token Rotativo y Contraseñas

- [x] **16.1** `POST /api/v1/auth/login` y `POST /api/v1/auth/register`
  emiten `refreshToken` opaco + `refreshExpiresIn`, con hash HMAC en
  `auth.refresh_tokens` y `family_id` por sesión.
- [x] **16.2** `POST /api/v1/auth/refresh` con rotación estricta:
  - El token usado pasa a `rotated` y se emite uno nuevo de la misma familia.
  - Reutilizar un token rotado/revocado marca `reused`, revoca toda la familia,
    revoca la sesión y responde `401 SESSION_REVOKED`; el `accessToken` asociado
    deja de ser válido.
  - Auditoría `auth.token_refreshed` y `auth.refresh_token_reuse_detected`.
- [x] **16.3** `POST /api/v1/auth/change-password` (`authenticateJwt`):
  - Valida la contraseña actual, rechaza reutilizarla y actualiza el hash bcrypt.
  - Revoca las demás sesiones y sus refresh tokens; conserva la sesión actual.
  - Audita `auth.password_changed` / `auth.password_change_failed`.
- [x] **16.4** `forgot-password` crea un desafío en `auth.recovery_challenges`
  (`purpose=password_reset`, 15 min, 5 intentos) y devuelve `204`. En desarrollo
  expone `X-Password-Reset-Token`; en producción no se expone.
- [x] **16.5** `POST /api/v1/auth/reset-password` valida el token temporal,
  actualiza la contraseña, consume el desafío, revoca todas las sesiones y
  refresh tokens, y audita `auth.password_reset_completed` /
  `auth.password_reset_failed`.
- [x] **16.6** MFA/passkeys (`auth.mfa_factors`, `auth.passkey_credentials`)
  quedan compatibles y opcionales; no bloquean login, refresh ni recuperación.
- [x] **16.7** Rutas registradas en `src/app.ts` bajo `/auth`; Swagger y
  `docs/api.md` actualizados con refresh, change/reset y códigos de error.
- [x] **16.8** Pruebas HTTP reales: login con refresh, rotación, reuso `401`
  `SESSION_REVOKED`, rechazo del token nuevo tras revocar la familia,
  cambio de contraseña con revocación de otra sesión, contraseña anterior
  inválida, reset con token de un solo uso, reuso `422 RESET_TOKEN_USED` y
  token inválido `422 INVALID_RESET_TOKEN`.
- [x] **16.9** Base restaurada al baseline (hashes de contraseña originales,
  sesiones, refresh tokens, desafíos, intentos, auditoría y notificaciones) y
  servidor temporal detenido.
- [x] **16.10** `npm run typecheck` sin errores.

---

## Punto 17 — Migración total del frontend a la API real

- [x] **17.1** Base arquitectónica en `asocia/src/`:
  - `stores/useAuthStore.ts` con sesión exclusivamente en memoria (`user`, tokens,
    roles, permisos, `isAuthenticated`, `can`, `canAny`, `reset`).
  - `lib/apiClient.ts` tipado contra `VITE_API_URL`, con Bearer, `Idempotency-Key`,
    `AbortSignal`, timeout de solicitud, refresh mutex y `ApiError` normalizado.
  - `lib/queryClient.ts` con reintentos selectivos, `staleTime`, `gcTime` y sin
    reintentos en 4xx.
  - `app/AppProviders.tsx` y `app/ModuleErrorBoundary.tsx` con limpieza de caché
    al cerrar sesión y reintento por módulo.
  - `features/auth/` con login, logout, forgot/reset/change-password validados con
    Zod, `ProtectedRoute` y `PermissionGuard`.
- [x] **17.2** Módulos migrados a `apiClient` + TanStack Query con claves de alcance
  por usuario/rol, `signal`, invalidación selectiva e `Idempotency-Key` en
  operaciones financieras:
  - Dashboard (`/dashboard/summary`).
  - Organización, configuración, roles, permisos y asignación de roles.
  - Socios: listado, ficha propia vs administrativa, alta, edición y estado.
  - Aportaciones, fondos, tesorería, movimientos y libro mayor.
  - Crédito: políticas, elegibilidad, solicitudes, workflow, desembolsos, cuotas,
    pagos y devengos.
  - Seguro: planes, pólizas, beneficiarios (tope 100 %), reclamos y liquidación.
  - Gobernanza: actividades, reuniones, asistencia, justificaciones y multas.
  - Notificaciones, reportes (JSON/CSV) y auditoría.
- [x] **17.3** Enrutador con `React.lazy` + `Suspense`, carga por demanda,
  `PermissionGuard` por ruta y `ModuleErrorBoundary` por sección.
- [x] **17.4** Limpieza estricta de mocks: eliminados los JSON demo, `demo-data.ts`,
  `asocia-workflows.ts`, `credit-finance.ts` y todos los componentes basados en
  estado ficticio. No quedan imports ni referencias a datos estáticos de prueba.
- [x] **17.5** `npm run typecheck` y `npm run build` sin errores; bundle dividido por
  módulos y sin el aviso de chunk > 500 kB.

---

## Punto 18 — Verificación y pruebas finales

- [x] **18.1** Backend temporal levantado en `127.0.0.1:4301` contra
  `127.0.0.1:15432` (`app_dev`) y frontend Vite en `http://localhost:5173`.
- [x] **18.2** Pruebas integradas de contrato: **34/34** comprobaciones correctas:
  login admin y socio, dashboard admin `200` vs socio `403`, consulta de socios,
  ficha propia, roles/permisos, reportes, CSV, auditoría, contador de
  notificaciones, aportación y movimiento de tesorería idempotentes (replay `200`
  con el mismo recurso), logout y revocación `401 SESSION_REVOKED`.
- [x] **18.3** Pruebas E2E de frontend en Chrome headless: **16/16** comprobaciones
  correctas: login admin, dashboard real con métricas, navegación SPA a socios,
  caché de TanStack Query, logout, limpieza total de caché, login socio, portal
  propio y bloqueo de `/members` con `403` de UI (`PermissionGuard`).
- [x] **18.4** Base restaurada al baseline: 3 socios, 0 obligaciones, 0 movimientos,
  0 comprobantes, 0 asientos, 0 idempotencia; 5 sesiones, 5 intentos y 8 eventos
  de auditoría originales. Sin productos de crédito, planes de seguro, pólizas,
  reclamos ni multas de prueba.
- [x] **18.5** Servidores temporales y Chrome headless detenidos.

---

## Punto 19 — Cuentas separadas, Fondo Voluntario, Rendimientos y Auditoría

- [x] **19.1** Migración `1764200000000-MemberAccountsProfitDistribution`
  aplicada en `app_dev`: `account_type`, `value_date`, configuración del mínimo
  voluntario, cuentas contables, comprobantes y tablas de rendimientos.
  La consolidación de cuentas demo por plan se resolvió reasignando movimientos
  y obligaciones a una cuenta canónica y cerrando duplicados, sin borrar datos.
- [x] **19.1.1** Migración `1764300000000-RepairActiveMemberSavingsAccounts`
  aplicada para dejar exactamente una cuenta activa por socio tras la
  consolidación. Quedaron 8 cuentas activas y 6 históricas cerradas sin saldo.
- [x] **19.2** Tres cuentas por socio:
  `contribution_certificate` (certificados), `ordinary_savings` (ahorro
  ordinario) y `voluntary_credit_fund` (fondo voluntario para crédito).
- [x] **19.3** Aportaciones obligatorias acreditadas a certificados; depósitos y
  retiros de tesorería al ahorro ordinario; el ahorro ordinario solo se retira
  en el mes de cierre anual.
- [x] **19.4** Fondo voluntario con depósitos, retiros, fecha exacta, monto
  mínimo configurable, comprobante secuencial y control de liquidez.
- [x] **19.5** Bloqueo dinámico de fondos por capital pendiente de créditos
  activos, con prelación fondo voluntario → ahorro ordinario → certificados.
- [x] **19.6** Elegibilidad de crédito considera certificados, ahorro ordinario y
  fondo voluntario disponible (no bloqueado).
- [x] **19.7** Distribución de rendimientos por saldo promedio diario ponderado,
  reparto exacto en centavos, asiento contable, comprobante por socio y
  restricción de una distribución por período cerrado.
- [x] **19.8** Comprobantes con `medio_pago`, `capital_amount`,
  `interest_amount` y `penalty_amount`; índice único por asociación/número.
- [x] **19.9** Rol `auditor_contador` (Auditor contador / Junta de Vigilancia)
  con permisos de solo lectura: `members.read`, `savings.read`, `loans.read`,
  `insurance.read`, `treasury.read`, `governance.read`, `fines.read` y
  `reports.view`.
- [x] **19.10** Reportes nuevos `savings-accounts`, `profit-distributions` y
  `receipts`, con exportación CSV.
- [x] **19.11** Frontend: cuentas separadas, panel de fondo voluntario,
  distribución de rendimientos, configuración del mínimo y rol de auditoría.
- [x] **19.12** `npm run typecheck` y `npm run build` correctos en backend y
  frontend.
- [x] **19.13** `npm run seed` ejecutado sobre `app_dev`: catálogo financiero
  actualizado con `SAV-CERTIFICATE`, `LOAN-VOLUNTARY`, `LOAN-PROFIT-DIST`,
  28 permisos y 10 roles.
- [x] **19.14** E2E HTTP reales contra el servidor en puerto 4307/4100 y
  `app_dev`: **64/64 comprobaciones correctas**. Incluye depósito bajo mínimo
  `422`, idempotencia, depósito/retiro voluntario, bloqueo por crédito activo,
  extracto con fecha valor, preview y distribución de rendimientos, replay,
  reportes y CSV, y rol `auditor_contador` con lecturas `200` y escrituras `403`.
- [x] **19.15** Limpieza de datos de prueba: 0 lotes, 0 asignaciones, 0
  movimientos voluntarios, 3 cuentas voluntarias vacías eliminadas,
  configuración restaurada a `0.00`, rol del socio restaurado a `member` y
  comprobantes base en 41. Los eventos de auditoría de la prueba se conservan.

---

## Decisiones técnicas

1. **`synchronize:false`**; la BD ya tiene DDL. No se alteran tablas existentes.
2. **Puerto 15432** por túnel SSH al `app_dev` real.
3. **Dinero como `numeric`**: las entidades lo leen como `string`; los DTOs lo convierten.
4. **Enums**: `@Column({ type:'enum', enum: X, enumName:'schema.type' })`.
5. **Auth**: `auth.users` + `password_credentials` + `user_role_assignments` → `roles`
   → `role_permissions` → `permissions`. El nombre sale de `core.persons`.
6. **Sesiones**: el JWT lleva `sid`; `authenticateJwt` valida `auth.sessions` para que
   el logout revoque de inmediato.
7. **Auditoría**: `audit.audit_events`, con `old/new_values_redacted`,
   `ip_hmac`, `user_agent_hash` y `request_id`.
8. **PII**: AES-256-GCM + HMAC-SHA256; claves `PII_ENCRYPTION_KEY` y `PII_HMAC_KEY`
   opcionales (si faltan se derivan del `JWT_SECRET`).
9. **Seed idempotente**: `npm run seed`; no duplica cuentas existentes.
10. **Migraciones legacy**: `src/migrations_legacy` nunca se carga desde `AppDataSource`.
11. **Refresh tokens**: valor opaco de 32 bytes, almacenado como HMAC-SHA256 en
    `auth.refresh_tokens`; rotación estricta por familia y revocación de sesión ante reuso.
12. **Recuperación de contraseña**: `auth.recovery_challenges` con token
    `<challengeId>.<secreto>`, HMAC, expiración de 15 minutos y máximo 5 intentos.

---

## Cuentas del seed

| Correo | Contraseña | Rol | Código |
|---|---|---|---|
| `admin@asocia.local` | `Admin1234` | `admin` | AS-001 |
| `socio@asocia.demo.ec` | `Asocia2026` | `member` | AS-002 |
| `tesorero@asocia.local` | `Asocia2026` | `treasurer` | AS-003 |

> Cambiar estas contraseñas antes de cualquier entorno real.

---

## Siguiente Paso Exacto

1. Completar el seed de `3.2b`: producto de crédito, política inicial y póliza de
   seguro inicial (la UI ya permite crearlos desde la aplicación).
2. Endurecer la operación: observabilidad del frontend, expiración proactiva de
   sesión, pruebas de accesibilidad y presupuesto de rendimiento por módulo.
3. Evaluar MFA/passkeys obligatorios por política (`auth.security_policies`) sin
   romper el flujo actual de login/refresh/recuperación.

---

## Registro de micro-tareas completadas

| Fecha | Micro-tarea | Resultado |
|---|---|---|
| 2026-11-22 | Inspección BD `app_dev` vía túnel 15432 | 10 esquemas, 89 tablas, esquema completo |
| 2026-11-22 | Análisis frontend | Contrato auth + 9 dominios |
| 2026-11-22 | `.env` corregido | `app_dev` en `127.0.0.1:15432` |
| 2026-11-22 | Entidades TypeORM | 89 entidades, 14 enums, 201 relaciones |
| 2026-11-22 | Auth + auditoría reales | Login/sesión/RBAC/audit_events |
| 2026-11-22 | Seed | 3 usuarios, 9 roles, 25 permisos |
| 2026-11-22 | Migración legacy neutralizada | `src/migrations_legacy` fuera del glob |
| 2026-11-22 | Documentación actualizada | README, api.md y este archivo |
| 2026-11-22 | E2E auth puerto 4001 | 5/5 comprobaciones correctas |
| 2026-11-22 | RBAC + autorización por objeto | admin 200 / member 403 FORBIDDEN; typecheck OK |
| 2026-11-22 | Punto 9: organización, configuración, roles y dashboard | 13/13 HTTP 200 OK; 2/2 negativos 403; auditoría verificada; typecheck OK |
| 2026-11-22 | Punto 10: padrón de socios y estados de membresía | 53/53 comprobaciones HTTP; base restaurada; auditoría verificada; typecheck OK |
| 2026-11-22 | Punto 11: aportaciones, fondos, tesorería y libro mayor | 12 endpoints; 120/120 comprobaciones HTTP; base restaurada; typecheck OK |
| 2026-11-22 | Punto 12: crédito (políticas, elegibilidad, solicitudes, desembolsos, pagos y devengos) | 24 endpoints; 62/62 comprobaciones HTTP; base restaurada; typecheck OK |
| 2026-11-22 | Punto 13: seguro (planes, pólizas, beneficiarios, reclamos y liquidaciones) | 25 endpoints; 109/109 comprobaciones HTTP; base restaurada; typecheck OK |
| 2026-11-22 | Punto 14: gobernanza (actividades, reuniones, asistencia, justificaciones y multas) | 30 endpoints; 54/54 comprobaciones HTTP; base restaurada; typecheck OK |
| 2026-11-22 | Punto 15: notificaciones, reportes consolidados y consulta de auditoría | 6 endpoints; notificaciones personales, 6 reportes JSON/CSV, auditoría admin 200 vs member 403 |
| 2026-11-22 | Punto 16: refresh rotativo, cambio y restablecimiento de contraseña | rotación estricta con revocación de familia, reset de un solo uso; 55/55 comprobaciones conjuntas; base restaurada; typecheck OK |
| 2026-11-23 | Punto 17: migración total del frontend a la API real | 11 módulos con TanStack Query + Zod + RBAC; mocks eliminados; lazy/Suspense sin chunk > 500 kB; typecheck/build OK |
| 2026-11-23 | Punto 18: verificación y pruebas finales | 34/34 pruebas de contrato, 16/16 E2E de UI, logout con caché limpia; base y servidores restaurados |
| 2026-12-04 | Punto 19: cuentas separadas, fondo voluntario, rendimientos y auditoría | migraciones 176420 y 176430 aplicadas; seed; 64/64 comprobaciones E2E; configuración/roles restaurados; typecheck/build OK |
