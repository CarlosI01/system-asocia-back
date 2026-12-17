import 'reflect-metadata'
import path from 'node:path'
import { DataSource } from 'typeorm'
import { env } from './env'
import { entities } from '../entities'

const migrationFiles = [
  // Solo se ejecutan las migraciones activas. La migración inicial antigua
  // (core.users / audit.audit_logs) vive en src/migrations_legacy y queda
  // deliberadamente fuera de este glob: app_dev ya tiene su propio DDL.
  path.join(__dirname, '..', 'migrations', '*.ts'),
  path.join(__dirname, '..', 'migrations', '*.js'),
]

export const AppDataSource = new DataSource({
  type: 'postgres',
  host: env.DB_HOST,
  port: env.DB_PORT,
  username: env.DB_USERNAME,
  password: env.DB_PASSWORD,
  database: env.DB_DATABASE,
  ssl: env.DB_SSL ? { rejectUnauthorized: false } : false,
  entities,
  migrations: migrationFiles,
  migrationsRun: false,
  // Cada migración se confirma por separado. Es necesario para poder agregar
  // valores a un enum en una migración y usarlos en la siguiente.
  migrationsTransactionMode: 'each',
  synchronize: false,
  logging: env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  extra: {
    max: 10,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 60000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  },
})

export default AppDataSource
