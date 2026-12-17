import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { authRateLimiter } from '../../middlewares/rateLimit'
import { validateBody } from '../../middlewares/validateBody'
import { authController } from './auth.controller'
import {
  changePasswordSchema,
  loginSchema,
  forgotPasswordSchema,
  refreshTokenSchema,
  registerSchema,
  resetPasswordSchema,
} from './auth.schema'

const router = Router()

/**
 * @openapi
 * /api/v1/auth/register:
 *   post:
 *     tags: [Auth]
 *     summary: Registrar una cuenta
 *     description: Crea un usuario con rol inicial `member` y devuelve un access token JWT.
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/RegisterRequest'
 *     responses:
 *       201:
 *         description: Cuenta creada
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthResponse'
 *       409:
 *         description: El correo ya está registrado
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 *       422:
 *         description: Datos inválidos
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 *       429:
 *         description: Rate limit
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 */
router.post('/register', authRateLimiter, validateBody(registerSchema), authController.register)

/**
 * @openapi
 * /api/v1/auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Iniciar sesión
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/LoginRequest'
 *     responses:
 *       200:
 *         description: Sesión iniciada
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthResponse'
 *       401:
 *         description: Credenciales inválidas
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 *       403:
 *         description: Cuenta inactiva
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 *       422:
 *         description: Datos inválidos
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 *       429:
 *         description: Rate limit
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 */
router.post('/login', authRateLimiter, validateBody(loginSchema), authController.login)

/**
 * @openapi
 * /api/v1/auth/refresh:
 *   post:
 *     tags: [Auth]
 *     summary: Rotar el refresh token y emitir un nuevo access token
 *     description: |
 *       Rotación estricta: el refresh token usado queda `rotated` y se emite uno
 *       nuevo de la misma familia. Si se reutiliza un token ya rotado o revocado,
 *       se revoca la familia completa y la sesión responde `401 SESSION_REVOKED`.
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [refreshToken]
 *             properties:
 *               refreshToken: { type: string }
 *     responses:
 *       200:
 *         description: Nuevo access token y nuevo refresh token
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AuthResponse'
 *       401:
 *         description: Refresh token inválido, expirado o reutilizado (`SESSION_REVOKED`)
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 *       422:
 *         description: Datos inválidos
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 */
router.post(
  '/refresh',
  authRateLimiter,
  validateBody(refreshTokenSchema),
  authController.refresh,
)

/**
 * @openapi
 * /api/v1/auth/reset-password:
 *   post:
 *     tags: [Auth]
 *     summary: Restablecer la contraseña con un token temporal
 *     description: |
 *       El token se genera en `forgot-password`, es de un solo uso, expira en 15
 *       minutos y admite un máximo de 5 intentos. Al completarse se revocan todas
 *       las sesiones y refresh tokens del usuario.
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token, password]
 *             properties:
 *               token: { type: string }
 *               password: { type: string, minLength: 8, maxLength: 72 }
 *     responses:
 *       204:
 *         description: Contraseña restablecida
 *       400:
 *         description: La cuenta no admite acceso por contraseña
 *       422:
 *         description: Token inválido, usado, expirado o bloqueado
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 */
router.post(
  '/reset-password',
  authRateLimiter,
  validateBody(resetPasswordSchema),
  authController.resetPassword,
)

/**
 * @openapi
 * /api/v1/auth/forgot-password:
 *   post:
 *     tags: [Auth]
 *     summary: Solicitar recuperación de contraseña
 *     description: |
 *       Responde siempre 204 para no revelar si el correo está registrado.
 *       Genera un `auth.recovery_challenges` de un solo uso y, fuera de
 *       producción, lo devuelve en el header `X-Password-Reset-Token` para
 *       pruebas automatizadas. En producción debe entregarse por correo.
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email: { type: string, format: email }
 *     responses:
 *       204:
 *         description: Solicitud registrada
 *       422:
 *         description: Datos inválidos
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 *       429:
 *         description: Rate limit
 */
router.post(
  '/forgot-password',
  authRateLimiter,
  validateBody(forgotPasswordSchema),
  authController.forgotPassword,
)

/**
 * @openapi
 * /api/v1/auth/me:
 *   get:
 *     tags: [Auth]
 *     summary: Obtener el usuario autenticado
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Usuario, roles y permisos efectivos
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 user:
 *                   $ref: '#/components/schemas/User'
 *                 traceId:
 *                   type: string
 *       401:
 *         description: Token ausente, inválido o expirado
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 */
router.get('/me', authenticateJwt, authController.me)

/**
 * @openapi
 * /api/v1/auth/change-password:
 *   post:
 *     tags: [Auth]
 *     summary: Cambiar la contraseña del usuario autenticado
 *     description: |
 *       Valida la contraseña actual y actualiza el hash bcrypt. Las demás
 *       sesiones activas del usuario se revocan junto con sus refresh tokens;
 *       la sesión que ejecuta el cambio permanece activa.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [currentPassword, newPassword]
 *             properties:
 *               currentPassword: { type: string }
 *               newPassword: { type: string, minLength: 8, maxLength: 72 }
 *     responses:
 *       200:
 *         description: Contraseña actualizada
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 data:
 *                   type: object
 *                   properties:
 *                     changed: { type: boolean }
 *                     revokedOtherSessions: { type: integer }
 *                 traceId: { type: string }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       422:
 *         description: Contraseña actual incorrecta o nueva contraseña inválida
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 */
router.post(
  '/change-password',
  authenticateJwt,
  validateBody(changePasswordSchema),
  authController.changePassword,
)

/**
 * @openapi
 * /api/v1/auth/logout:
 *   post:
 *     tags: [Auth]
 *     summary: Cerrar sesión
 *     description: Con JWT stateless el cliente debe descartar el token. Queda preparado para refresh tokens.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       204:
 *         description: Sesión cerrada
 *       401:
 *         description: Token ausente, inválido o expirado
 *         content:
 *           application/problem+json:
 *             schema:
 *               $ref: '#/components/schemas/Problem'
 */
router.post('/logout', authenticateJwt, authController.logout)

export default router
