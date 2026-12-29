import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import swaggerUi from 'swagger-ui-express'
import { corsOrigins, env } from './config/env'
import { swaggerSpec, swaggerUiOptions } from './config/swagger'
import { errorHandler } from './middlewares/errorHandler'
import { notFound } from './middlewares/notFound'
import { apiRateLimiter } from './middlewares/rateLimit'
import { requestLogger } from './middlewares/requestLogger'
import authRoutes from './modules/auth/auth.routes'
import adminRoutes from './modules/admin/admin.routes'
import dashboardRoutes from './modules/dashboard/dashboard.routes'
import healthRoutes from './modules/health/health.routes'
import { membersRouter } from './modules/members/members.routes'
import organizationRoutes from './modules/organization/organization.routes'
import { configurationRouter } from './modules/configuration/configuration.routes'
import { adminExpensesRouter } from './modules/admin-expenses/admin-expenses.routes'
import {
  memberRolesRouter,
  permissionsRouter,
  rolesRouter,
} from './modules/roles/roles.routes'
import { savingsRouter } from './modules/savings/savings.routes'
import { creditRouter, loansRouter } from './modules/credit/credit.routes'
import { insuranceRouter } from './modules/insurance/insurance.routes'
import {
  finesRouter,
  governanceRouter,
  meetingsRouter,
} from './modules/governance/governance.routes'
import {
  fundsRouter,
  ledgerRouter,
  treasuryRouter,
} from './modules/treasury/treasury.routes'
import { notificationsRouter } from './modules/notifications/notifications.routes'
import { reportsRouter } from './modules/reports/reports.routes'
import { auditRouter } from './modules/audit/audit.routes'
import { secretariatRouter } from './modules/secretariat/secretariat.routes'
import { liquidationsRouter } from './modules/liquidations/liquidations.routes'
import { AppError } from './utils/AppError'

// Orígenes válidos en desarrollo para probar los frontends desde el móvil.
// Se aceptan localhost/127.0.0.1 y cualquier IPv4 privada (192.168.x.x,
// 10.x.x.x, 172.16-31.x.x) en los puertos de Vite.
const DEV_FRONTEND_PORTS = new Set(['5173', '5174'])
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const PRIVATE_IPV4 =
  /^(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/

export function isDevOriginAllowed(origin: string): boolean {
  let parsed: URL

  try {
    parsed = new URL(origin)
  } catch {
    return false
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  if (!DEV_FRONTEND_PORTS.has(parsed.port)) return false

  const hostname = parsed.hostname.toLowerCase()
  return LOCAL_HOSTNAMES.has(hostname) || PRIVATE_IPV4.test(hostname)
}

export function createApp() {
  const app = express()

  app.disable('x-powered-by')
  app.set('trust proxy', 1)

  app.use(requestLogger)
  app.use(
    helmet({
      // Swagger UI usa estilos/scripts inline. En producción se debe definir una CSP
      // específica para /api/docs en lugar de deshabilitarla globalmente.
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    }),
  )
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || corsOrigins.includes(origin)) {
          return callback(null, true)
        }

        // En desarrollo se permite acceder desde el móvil usando la IP privada
        // del PC (http://192.168.x.x:5173|5174, http://10.x.x.x, 172.16-31.x.x).
        if (env.NODE_ENV !== 'production' && isDevOriginAllowed(origin)) {
          return callback(null, true)
        }

        return callback(
          new AppError(403, 'CORS_ORIGIN_DENIED', 'El origen no está autorizado por CORS.'),
        )
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'X-Request-Id', 'Idempotency-Key'],
      exposedHeaders: ['X-Request-Id', 'X-Password-Reset-Token'],
    }),
  )
  // La recepción en Ventanilla envía los tres documentos del checklist
  // (PDF/imagen) en una sola solicitud; se permite un límite mayor solo en
  // esa ruta sin relajar el límite general de la API.
  app.use(`${env.API_PREFIX}/credit/window`, express.json({ limit: '16mb' }))
  // La subida del documento firmado (PDF/imagen) viaja en base64 hacia las
  // solicitudes de crédito; se permite el mismo límite amplio que Ventanilla.
  app.use(`${env.API_PREFIX}/credit/applications`, express.json({ limit: '16mb' }))
  // La solicitud oficial adjunta cédula y planilla de luz renovadas (base64).
  app.use(`${env.API_PREFIX}/credit/request-form`, express.json({ limit: '24mb' }))
  app.use(express.json({ limit: env.BODY_LIMIT }))
  app.use(express.urlencoded({ extended: false, limit: env.BODY_LIMIT }))

  app.get('/', (_req, res) => {
    res.status(200).json({
      service: 'asocia-api',
      version: '0.1.0',
      docs: '/api/docs',
      health: `${env.API_PREFIX}/health`,
    })
  })

  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec, swaggerUiOptions))
  app.get('/api/docs.json', (_req, res) => {
    res.status(200).json(swaggerSpec)
  })

  app.use(env.API_PREFIX, apiRateLimiter)
  app.use(`${env.API_PREFIX}/health`, healthRoutes)
  app.use(`${env.API_PREFIX}/auth`, authRoutes)
  app.use(`${env.API_PREFIX}/admin`, adminRoutes)
  app.use(`${env.API_PREFIX}/organizations`, organizationRoutes)
  app.use(`${env.API_PREFIX}/configuration`, configurationRouter)
  app.use(`${env.API_PREFIX}/admin-expenses`, adminExpensesRouter)
  app.use(`${env.API_PREFIX}/roles`, rolesRouter)
  app.use(`${env.API_PREFIX}/permissions`, permissionsRouter)
  // El router de roles conserva `/members/:memberId/roles`; el router del
  // padrón añade `/members`, `/members/me` y `/members/:memberId`.
  app.use(`${env.API_PREFIX}/members`, memberRolesRouter)
  app.use(`${env.API_PREFIX}/members`, membersRouter)
  app.use(`${env.API_PREFIX}/dashboard`, dashboardRoutes)
  app.use(`${env.API_PREFIX}/savings`, savingsRouter)
  app.use(`${env.API_PREFIX}/credit`, creditRouter)
  app.use(`${env.API_PREFIX}/loans`, loansRouter)
  app.use(`${env.API_PREFIX}/insurance`, insuranceRouter)
  app.use(`${env.API_PREFIX}/governance`, governanceRouter)
  app.use(`${env.API_PREFIX}/meetings`, meetingsRouter)
  app.use(`${env.API_PREFIX}/fines`, finesRouter)
  app.use(`${env.API_PREFIX}/funds`, fundsRouter)
  app.use(`${env.API_PREFIX}/treasury`, treasuryRouter)
  app.use(`${env.API_PREFIX}/ledger`, ledgerRouter)
  app.use(`${env.API_PREFIX}/notifications`, notificationsRouter)
  app.use(`${env.API_PREFIX}/reports`, reportsRouter)
  app.use(`${env.API_PREFIX}/audit`, auditRouter)
  app.use(`${env.API_PREFIX}/secretariat`, secretariatRouter)
  app.use(`${env.API_PREFIX}/liquidations`, liquidationsRouter)

  app.use(notFound)
  app.use(errorHandler)

  return app
}
