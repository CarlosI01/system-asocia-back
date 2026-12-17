import type { Request } from 'express'
import { env } from '../../config/env'
import { AppError } from '../../utils/AppError'
import { asyncHandler } from '../../utils/asyncHandler'
import { authService, type RequestMeta } from './auth.service'

function metaFrom(req: Request): RequestMeta {
  return {
    traceId: req.traceId,
    ipAddress: req.ip,
    userAgent: req.get('user-agent'),
  }
}

export const authController = {
  register: asyncHandler(async (req, res) => {
    const session = await authService.register(req.body, metaFrom(req))

    res.status(201).json({
      ...session,
      traceId: req.traceId,
    })
  }),

  login: asyncHandler(async (req, res) => {
    const session = await authService.login(req.body, metaFrom(req))

    res.status(200).json({
      ...session,
      traceId: req.traceId,
    })
  }),

  forgotPassword: asyncHandler(async (req, res) => {
    const resetToken = await authService.forgotPassword(req.body.email, metaFrom(req))

    // Solo en desarrollo/pruebas se expone el token para poder automatizar el
    // flujo. En producción el token se entrega exclusivamente por un canal
    // externo (correo) y la respuesta sigue siendo 204.
    if (resetToken && env.NODE_ENV !== 'production') {
      res.setHeader('X-Password-Reset-Token', resetToken)
    }

    res.status(204).send()
  }),

  resetPassword: asyncHandler(async (req, res) => {
    await authService.resetPassword(req.body.token, req.body.password, metaFrom(req))

    res.status(204).send()
  }),

  refresh: asyncHandler(async (req, res) => {
    const session = await authService.refresh(req.body.refreshToken, metaFrom(req))

    res.status(200).json({
      ...session,
      traceId: req.traceId,
    })
  }),

  changePassword: asyncHandler(async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }

    const revokedOtherSessions = await authService.changePassword(
      req.user.sub,
      req.body.currentPassword,
      req.body.newPassword,
      req.user.sid,
      metaFrom(req),
    )

    res.status(200).json({
      data: {
        changed: true,
        revokedOtherSessions,
      },
      traceId: req.traceId,
    })
  }),

  me: asyncHandler(async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }

    const user = await authService.me(req.user.sub)

    res.status(200).json({
      user,
      traceId: req.traceId,
    })
  }),

  logout: asyncHandler(async (req, res) => {
    await authService.logout(req.user?.sid, metaFrom(req))

    res.status(204).send()
  }),
}
