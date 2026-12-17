import jwt, { type JwtPayload, type SignOptions } from 'jsonwebtoken'
import { env } from '../config/env'
import { AppError } from './AppError'

export type AccessTokenPayload = JwtPayload & {
  sub: string
  email: string
  roles: string[]
  /** Id de la fila en auth.sessions. */
  sid?: string
  /** Asociación activa del usuario. */
  aid?: string
}

export function signAccessToken(user: {
  id: string
  email: string
  roles: string[]
  sessionId?: string
  associationId?: string | null
}): {
  accessToken: string
  expiresIn: number
} {
  const accessToken = jwt.sign(
    {
      email: user.email,
      roles: user.roles,
      ...(user.sessionId ? { sid: user.sessionId } : {}),
      ...(user.associationId ? { aid: user.associationId } : {}),
    },
    env.JWT_SECRET,
    {
      subject: user.id,
      expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    },
  )

  const decoded = jwt.decode(accessToken)
  const expiresIn =
    decoded && typeof decoded === 'object' && decoded.exp && decoded.iat
      ? decoded.exp - decoded.iat
      : 900

  return { accessToken, expiresIn }
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, {
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    })

    if (
      typeof payload === 'string' ||
      typeof payload.sub !== 'string' ||
      typeof payload.email !== 'string' ||
      !Array.isArray(payload.roles) ||
      payload.roles.some((role) => typeof role !== 'string') ||
      (payload.sid !== undefined && typeof payload.sid !== 'string') ||
      (payload.aid !== undefined && typeof payload.aid !== 'string')
    ) {
      throw new AppError(401, 'INVALID_TOKEN', 'El token de acceso no es válido.')
    }

    return payload as AccessTokenPayload
  } catch (error) {
    if (error instanceof AppError) throw error
    if (error instanceof jwt.TokenExpiredError) {
      throw new AppError(401, 'TOKEN_EXPIRED', 'El token de acceso expiró.')
    }
    throw new AppError(401, 'INVALID_TOKEN', 'El token de acceso no es válido.')
  }
}
