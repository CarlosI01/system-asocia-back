import 'reflect-metadata'
import { createServer } from 'node:http'
import { AppDataSource } from './config/database'
import { env } from './config/env'
import { logger } from './config/logger'
import { createApp } from './app'
import { assertPortAvailable } from './utils/portGuard'

async function bootstrap() {
  try {
    // Evita el fallo silencioso de Windows cuando otro proceso (por ejemplo
    // NoMachine) comparte el mismo puerto con SO_REUSEADDR.
    assertPortAvailable(env.PORT)

    logger.info('Inicializando DataSource de TypeORM...')
    await AppDataSource.initialize()
    logger.info('Conexión con PostgreSQL establecida con éxito.')

    const app = createApp()
    const server = createServer(app)

    server.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        logger.fatal(
          `El puerto ${env.PORT} ya está ocupado. Cambia PORT en backend/.env y vuelve a iniciar.`,
        )
      } else {
        logger.fatal({ err: error }, 'Error del servidor HTTP.')
      }
      process.exit(1)
    })

    server.listen({ port: env.PORT, host: env.HOST, ipv6Only: false }, () => {
      logger.info(
        `Servidor HTTP corriendo en http://localhost:${env.PORT} y http://127.0.0.1:${env.PORT} (${env.NODE_ENV})`,
      )
      logger.info(`Documentación Swagger disponible en http://localhost:${env.PORT}/api/docs`)
    })

    const shutdown = async (signal: string) => {
      logger.info(`Señal ${signal} recibida. Iniciando cierre elegante...`)

      server.close(async () => {
        logger.info('Servidor HTTP cerrado.')
        try {
          if (AppDataSource.isInitialized) {
            await AppDataSource.destroy()
            logger.info('Conexión a PostgreSQL cerrada.')
          }
          process.exit(0)
        } catch (dbError) {
          logger.error({ err: dbError }, 'Error al cerrar la base de datos.')
          process.exit(1)
        }
      })

      // Forzar salida si el cierre tarda más de 10 segundos
      setTimeout(() => {
        logger.error('No se pudo cerrar limpiamente en 10s. Forzando salida.')
        process.exit(1)
      }, 10000).unref()
    }

    process.on('SIGINT', () => shutdown('SIGINT'))
    process.on('SIGTERM', () => shutdown('SIGTERM'))

    process.on('unhandledRejection', (reason) => {
      logger.fatal({ err: reason }, 'Unhandled Promise Rejection detectada.')
    })

    process.on('uncaughtException', (error) => {
      logger.fatal({ err: error }, 'Uncaught Exception detectada.')
      process.exit(1)
    })
  } catch (error) {
    logger.fatal({ err: error }, 'Error fatal durante el arranque de la aplicación.')
    process.exit(1)
  }
}

bootstrap()
