import path from 'node:path'
import dotenv from 'dotenv'
import { z } from 'zod'

dotenv.config({ path: path.resolve(__dirname, '../../.env') })

const booleanFromEnv = z.preprocess((value) => {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['true', '1', 'yes', 'y'].includes(normalized)) return true
    if (['false', '0', 'no', 'n', ''].includes(normalized)) return false
  }
  return value
}, z.boolean())

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // 4000 es el puerto por defecto de NoMachine (nxd.exe); usamos 4100.
  PORT: z.coerce.number().int().positive().default(4100),
  // `0.0.0.0` escucha en todas las interfaces IPv4 (localhost, 127.0.0.1 y la
  // IP privada del PC) para poder abrir la app desde el móvil en la misma Wi-Fi.
  HOST: z.string().default('0.0.0.0'),
  API_PREFIX: z.string().startsWith('/').default('/api/v1'),
  CORS_ORIGIN: z
    .string()
    .default(
      'http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174',
    ),
  BODY_LIMIT: z.string().default('1mb'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().int().positive().default(5432),
  DB_USERNAME: z.string().default('app_user'),
  DB_PASSWORD: z.string().default('oracle2002@'),
  DB_DATABASE: z.string().default('app_db'),
  DB_SSL: booleanFromEnv.default(false),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET debe tener al menos 32 caracteres'),
  JWT_EXPIRES_IN: z.string().default('15m'),
  JWT_ISSUER: z.string().default('asocia-api'),
  JWT_AUDIENCE: z.string().default('asocia-web'),

  BCRYPT_ROUNDS: z.coerce.number().int().min(10).max(15).default(12),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(15 * 60 * 1000),

  // Claves para PII (AES-256-GCM) y búsquedas ciegas (HMAC-SHA256).
  // Si se omiten se derivan del JWT_SECRET (solo recomendable en desarrollo).
  PII_ENCRYPTION_KEY: z.string().min(16).optional(),
  PII_HMAC_KEY: z.string().min(16).optional(),
})

const parsed = envSchema.safeParse(process.env)

if (!parsed.success) {
  const issues = parsed.error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('\n')

  console.error(`[config] Variables de entorno inválidas:\n${issues}`)
  process.exit(1)
}

export const env = parsed.data

export const corsOrigins = env.CORS_ORIGIN.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)
