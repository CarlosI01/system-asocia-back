import type { RequestHandler } from 'express'
import { AppDataSource } from '../config/database'
import { Session } from '../entities'
import { AuthSessionStatus } from '../entities/enums'
import { AppError } from '../utils/AppError'
import { verifyAccessToken } from '../utils/jwt'

export const authenticateJwt: RequestHandler = async (req, _res, next) => {
  try {
    const authorization = req.header('authorization')

    if (!authorization?.startsWith('Bearer ')) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'Debes enviar un token Bearer.')
    }

    const token = authorization.slice('Bearer '.length).trim()

    if (!token) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'El token Bearer está vacío.')
    }

    const payload = verifyAccessToken(token)

    // El JWT es de corta duración, pero además validamos que la sesión siga
    // activa para que el logout revoque el token de inmediato.
    if (payload.sid) {
      const session = await AppDataSource.getRepository(Session).findOne({
        where: { id: payload.sid },
      })

      if (
        !session ||
        session.status !== AuthSessionStatus.ACTIVE ||
        session.revokedAt ||
        session.expiresAt.getTime() <= Date.now()
      ) {
        throw new AppError(401, 'SESSION_REVOKED', 'La sesión ya no está activa.')
      }
    }

    req.user = payload
    next()
  } catch (error) {
    next(error)
  }
}
