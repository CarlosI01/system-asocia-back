import path from 'node:path'
import swaggerJsdoc from 'swagger-jsdoc'
import { env } from './env'

const sourceRoot = path.resolve(__dirname, '..')

// En Windows path.join() produce `\`, que los globs interpretan como escape.
const toGlob = (...segments: string[]) =>
  path.join(sourceRoot, ...segments).split(path.sep).join('/')

export const swaggerSpec = swaggerJsdoc({
  definition: {
    openapi: '3.0.3',
    info: {
      title: 'ASOCIA API',
      version: '0.1.0',
      description:
        'API REST de ASOCIA. Base inicial con autenticación JWT, PostgreSQL/TypeORM, auditoría y esquemas `core`/`audit`.',
    },
    servers: [
      {
        url: `http://localhost:${env.PORT}${env.API_PREFIX}`,
        description: 'Servidor local',
      },
    ],
    tags: [
      { name: 'Health', description: 'Estado del servicio y de la base de datos.' },
      { name: 'Auth', description: 'Registro, login y sesión.' },
      { name: 'Organization', description: 'Datos institucionales y configuración general.' },
      { name: 'Members', description: 'Padrón de socios, ficha y estados de membresía.' },
      { name: 'Roles', description: 'Roles, permisos y asignación a socios.' },
      { name: 'Dashboard', description: 'Indicadores, alertas y actividad reciente.' },
      { name: 'Savings', description: 'Aportaciones, obligaciones, comprobantes y extracto por socio.' },
      { name: 'Treasury', description: 'Fondos, caja, movimientos y resumen de tesorería.' },
      { name: 'Ledger', description: 'Libro mayor general y asientos contables.' },
      { name: 'Credit', description: 'Políticas, elegibilidad, solicitudes y desembolsos de crédito.' },
      { name: 'Loans', description: 'Préstamos, cronograma, devengos, pagos y comprobantes.' },
      {
        name: 'Insurance',
        description: 'Planes de seguro, pólizas por socio, beneficiarios, reclamos y liquidaciones.',
      },
      {
        name: 'Governance',
        description: 'Actividades, reuniones, asistencia, justificaciones, multas y reglas.',
      },
      {
        name: 'Meetings',
        description: 'Reuniones visibles para el socio invitado y respuestas de convocatoria.',
      },
      {
        name: 'Fines',
        description: 'Multas por inasistencia, aprobación, exoneración y pago al fondo de multas.',
      },
      {
        name: 'Notifications',
        description: 'Bandeja personal, contador y marcado de notificaciones como leídas.',
      },
      {
        name: 'Reports',
        description: 'Reportes consolidados autoritativos en JSON y CSV.',
      },
      {
        name: 'Audit',
        description: 'Consulta paginada y filtrable de la auditoría inmutable.',
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
      schemas: {
        RegisterRequest: {
          type: 'object',
          required: ['name', 'email', 'password'],
          properties: {
            name: { type: 'string', minLength: 3, maxLength: 160, example: 'María Fernanda López' },
            email: { type: 'string', format: 'email', example: 'socio@asocia.demo.ec' },
            password: {
              type: 'string',
              minLength: 8,
              maxLength: 72,
              description: 'Debe incluir al menos una letra y un número.',
              example: 'Asocia2026',
            },
          },
        },
        LoginRequest: {
          type: 'object',
          required: ['email', 'password'],
          properties: {
            email: { type: 'string', format: 'email', example: 'socio@asocia.demo.ec' },
            password: { type: 'string', example: 'Asocia2026' },
          },
        },
        User: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            email: { type: 'string', format: 'email' },
            roles: { type: 'array', items: { type: 'string' }, example: ['member'] },
            permissions: {
              type: 'array',
              items: { type: 'string' },
              example: ['member.own', 'savings.read', 'loans.apply'],
            },
            status: { type: 'string', example: 'active' },
            createdAt: { type: 'string', format: 'date-time' },
          },
        },
        AuthResponse: {
          type: 'object',
          properties: {
            accessToken: { type: 'string' },
            refreshToken: {
              type: 'string',
              description: 'Token opaco de rotación estricta. Se invalida al usarse.',
            },
            tokenType: { type: 'string', example: 'Bearer' },
            expiresIn: { type: 'integer', example: 900 },
            refreshExpiresIn: { type: 'integer', example: 2592000 },
            user: { $ref: '#/components/schemas/User' },
            traceId: { type: 'string' },
          },
        },
        Problem: {
          type: 'object',
          required: ['type', 'title', 'status', 'detail', 'code'],
          properties: {
            type: { type: 'string', format: 'uri' },
            title: { type: 'string' },
            status: { type: 'integer' },
            detail: { type: 'string' },
            code: { type: 'string', example: 'VALIDATION_ERROR' },
            errors: {
              type: 'array',
              items: { type: 'object', additionalProperties: true },
            },
            traceId: { type: 'string' },
          },
        },
      },
    },
  },
  apis: [
    toGlob('modules', '**', '*.routes.ts'),
    toGlob('modules', '**', '*.routes.js'),
  ],
})

export const swaggerUiOptions = {
  customSiteTitle: 'ASOCIA API Docs',
  swaggerOptions: {
    persistAuthorization: true,
    displayRequestDuration: true,
  },
}
