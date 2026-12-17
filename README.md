# ASOCIA API — Backend

API REST de **ASOCIA** construida con **Node.js + TypeScript + Express + TypeORM + PostgreSQL**.

> **Estado:** módulos de negocio completos contra `app_dev`, 92 entidades TypeORM,
> auditoría en `audit.audit_events`, cuentas separadas por socio, fondo voluntario
> para crédito, distribución de rendimientos y rol de auditoría de solo lectura.

---

## 1. Requisitos previos

- Node.js **>= 20**
- PostgreSQL **>= 14** con el esquema real de `app_dev` ya creado
- npm
- Túnel SSH a la base remota (ver sección 3)

## 2. Instalación

```bash
cd backend
npm install
cp .env.example .env   # ajusta valores si hace falta
```

Variables principales (`.env`):

| Variable | Default | Descripción |
|---|---|---|
| `DB_HOST` / `DB_PORT` | `100.124.145.29` / `5432` | Host y puerto del PostgreSQL de `app_dev` |
| `DB_USERNAME` / `DB_PASSWORD` / `DB_DATABASE` | `app_user` / `oracle2002@` / `app_dev` | Credenciales reales |
| `DB_SSL` | `false` | SSL/TLS hacia PostgreSQL |
| `JWT_SECRET` | — | Secreto firme (>32 chars). **Obligatorio** |
| `JWT_EXPIRES_IN` | `15m` | TTL del access token |
| `JWT_ISSUER` / `JWT_AUDIENCE` | `asocia-api` / `asocia-web` | Reclamos del JWT |
| `BCRYPT_ROUNDS` | `12` | Coste del hash de contraseñas |
| `AUTH_RATE_LIMIT_MAX` | `10` | Peticiones por ventana en rutas auth |
| `RATE_LIMIT_WINDOW_MS` | `900000` | Ventana del rate limiter (15 min) |
| `CORS_ORIGIN` | `http://localhost:5173,http://127.0.0.1:5173` | Orígenes permitidos (coma separado) |
| `PORT` / `API_PREFIX` | `4100` / `/api/v1` | Puerto y prefijo de la API |
| `HOST` | `::` | Interfaz de escucha; `::` con dual-stack atiende IPv4 e IPv6 |
| `PII_ENCRYPTION_KEY` / `PII_HMAC_KEY` | opcional | Claves de cifrado PII/HMAC; si faltan se derivan del `JWT_SECRET` |

> ⚠️ `.env` está en `.gitignore`. Nunca subas secretos al repositorio.

## 3. Base de datos

La base real es **`app_dev`** en un PostgreSQL remoto accesible directamente:

- La API se conecta a **`100.124.145.29:5432`**.
- El `localhost:5432` de la máquina de desarrollo es **otra** instancia PostgreSQL
  y no contiene `app_dev`.
- `synchronize: false`: el DDL se gestiona con migraciones; TypeORM no crea ni
  altera tablas automáticamente.
- `app_dev` tiene aplicadas `1764100000000-BusinessImprovements`,
  `1764200000000-MemberAccountsProfitDistribution` y
  `1764300000000-RepairActiveMemberSavingsAccounts`. Para un entorno nuevo
  ejecutar `npm run migration:run`.
- La migración inicial antigua (`core.users` / `audit.audit_logs`) está en
  `src/migrations_legacy/` y **no** se carga desde `AppDataSource`.
- El esquema completo tiene **92 tablas** en 10 esquemas: `auth`, `core`, `savings`,
  `finance`, `credit`, `insurance`, `governance`, `documents`, `notifications`, `audit`.

### Seed de desarrollo

```bash
npm run seed
```

Crea de forma idempotente la asociación, 10 roles, 28 permisos, catálogo
financiero y tres cuentas:

| Correo | Contraseña | Rol |
|---|---|---|
| `admin@asocia.local` | `Admin1234` | `admin` |
| `socio@asocia.demo.ec` | `Asocia2026` | `member` |
| `tesorero@asocia.local` | `Asocia2026` | `treasurer` |

> Cambiar estas contraseñas antes de cualquier entorno real.

## 4. Ejecutar

```bash
npm run dev      # tsx watch
npm run build    # tsc -> dist/
npm start        # node dist/main.js
npm run typecheck
npm run test:accounts-profit   # E2E HTTP de cuentas, fondo voluntario y rendimientos
```

> `test:accounts-profit` usa `http://127.0.0.1:4100/api/v1` por defecto. Se puede
> cambiar con `API_URL`.

- Swagger UI: <http://localhost:4100/api/docs>
- Spec JSON: <http://localhost:4100/api/docs.json>

> El puerto **4000** está ocupado por NoMachine (`nxd.exe`). Por eso la API usa
> **4100**; en Windows ambos procesos pueden quedar "escuchando" el 4000 y el
> navegador recibe `ERR_EMPTY_RESPONSE`. El backend valida el puerto al arrancar.

## 5. Estructura

```text
backend/
├── .env.example
├── package.json
├── tsconfig.json
├── README.md
├── PROGRESO_BACKEND.md
├── docs/
│   └── api.md                    # referencia de endpoints
├── scripts/
│   ├── e2e-accounts-profit.cjs   # E2E de cuentas, fondo voluntario y rendimientos
│   ├── generate-entities.cjs     # introspección de app_dev -> entidades
│   └── smoke-test.ps1            # prueba HTTP de humo
└── src/
    ├── main.ts                   # bootstrap, cierre elegante
    ├── app.ts                    # middleware chain y rutas
    ├── config/                   # env, database, logger, permissions, swagger
    ├── entities/                 # 92 entidades por esquema + enums.ts
    ├── migrations/               # migraciones activas
    ├── migrations_legacy/        # migración inicial obsoleta, no se ejecuta
    ├── middlewares/              # authenticateJwt, requirePermission, requireSelfOrPermission, ...
    ├── modules/
    │   ├── admin/                # diagnóstico RBAC (access-check)
    │   ├── auth/                 # routes/controller/service/schema + bootstrap
    │   ├── authorization/        # roles/permisos efectivos y vínculo usuario-socio
    │   ├── audit/                # audit.service.ts -> audit.audit_events
    │   └── health/               # liveness/readiness
    ├── scripts/                  # seed.ts
    ├── types/                    # augmentation de Express.Request
    └── utils/                    # AppError, asyncHandler, jwt, crypto
```

## 6. Endpoints

| Método | Ruta | Auth | Descripción |
|---|---|---|---|
| `GET` | `/` | No | Info del servicio |
| `GET` | `/api/v1/health` | No | Liveness |
| `GET` | `/api/v1/health/ready` | No | Readiness (chequea BD) |
| `POST` | `/api/v1/auth/register` | No | Crea persona/socio/usuario `member` y devuelve JWT |
| `POST` | `/api/v1/auth/login` | No | Login, crea `auth.sessions` y devuelve JWT |
| `POST` | `/api/v1/auth/forgot-password` | No | Solicitud de recuperación; siempre `204` |
| `GET` | `/api/v1/auth/me` | Sí | Usuario, roles y permisos efectivos |
| `POST` | `/api/v1/auth/logout` | Sí | Revoca la sesión (`auth.sessions`) y devuelve `204` |
| `GET` | `/api/v1/admin/access-check` | Sí + `treasury.read` | Diagnóstico RBAC; `admin` pasa por comodín |
| `GET` | `/api/v1/admin/members/:memberId/access-check` | Sí + propio o `members.manage` | Diagnóstico de autorización por objeto |
| `GET` | `/api/v1/savings/voluntary-fund` | Sí + `treasury.read`/`savings.collect` | Saldos del fondo voluntario, bloqueo y disponible |
| `POST` | `/api/v1/savings/voluntary-deposits` | Sí + `savings.collect` | Depósito voluntario con mínimo e idempotencia |
| `POST` | `/api/v1/savings/voluntary-withdrawals` | Sí + `savings.collect` | Retiro con liquidez y fondos no bloqueados |
| `POST` | `/api/v1/credit/profit-distributions/preview` | Sí + `credit.profit_distribute` | Cálculo previo de rendimientos |
| `POST` | `/api/v1/credit/profit-distributions` | Sí + `credit.profit_distribute` | Distribución atómica con comprobantes |
| `GET` | `/api/v1/credit/profit-distributions` | Sí + `loans.read`/`treasury.read` | Historial de distribuciones |

Ejemplo:

```bash
curl -X POST http://127.0.0.1:4100/api/v1/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@asocia.local","password":"Admin1234"}'

curl http://127.0.0.1:4100/api/v1/auth/me \
  -H 'Authorization: Bearer <accessToken>'
```

## 7. Autenticación y auditoría

- Registro transaccional: `core.persons` + `core.person_contacts` (correo cifrado)
  + `core.members` (`AS-###`) + `auth.users` + `auth.password_credentials`
  + `auth.user_role_assignments`.
- Login: bcrypt, bloqueo temporal tras intentos fallidos, `auth.login_attempts`,
  `auth.sessions` y JWT con `sid`.
- Logout: marca la sesión como `revoked`; `authenticateJwt` valida la sesión en cada
  petición, por lo que el token deja de servir y responde `401 SESSION_REVOKED`.
- `forgot-password` no revela si el correo existe.
- Auditoría append-only en `audit.audit_events` con actor, entidad, snapshots
  redactados, `request_id`, HMAC de IP y hash de user-agent.
- PII: AES-256-GCM para valores sensibles y HMAC-SHA256 para búsquedas ciegas.
- Roles/permisos: 10 roles y **28 permisos**, resueltos en servidor; el cliente no
  decide permisos. Incluye `auditor_contador` de solo lectura.
- RBAC: `requirePermission` / `requireAnyPermission` cargan roles y permisos desde la BD
  y aplican `403 FORBIDDEN`; el rol `admin` es comodín.
- Autorización por objeto: `requireSelfOrPermission` permite al socio acceder a su propio
  `userId`/`memberId` salvo que tenga el permiso administrativo correspondiente.

## 8. Seguridad

- Contraseñas con `bcryptjs` (coste configurable, mínimo 10).
- JWT `HS256` con issuer/audience validados y TTL corto (`15m`).
- `helmet`, CORS restrictivo, `express-rate-limit` global y específico en auth.
- Errores RFC 7807 (`application/problem+json`) con `code`, `detail`, `errors`,
  `traceId` y alias `message` para el frontend.
- Logs con `pino`, sin tokens ni contraseñas.
- Autorización denegar-por-defecto con RBAC y alcance por objeto.

## 9. Próximos pasos

1. Módulos `members`, `savings`, `finance/treasury`, `credit`, `insurance`,
   `governance`, `notifications`, `reports` y consulta de auditoría.
2. Seed de fondos, plan de aportación, producto de crédito y póliza de seguro.
3. Refresh token rotativo en cookie `HttpOnly`, reset/change password y MFA opcional.
4. Pruebas unitarias, de integración y de contrato.
5. Integración del frontend: `AuthProvider`, rutas protegidas y cliente HTTP único.
