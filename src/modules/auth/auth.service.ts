import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { In, IsNull, MoreThan, Or, type EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import { env } from '../../config/env'
import { logger } from '../../config/logger'
import { permissionsForRoles, type Permission as PermissionCode } from '../../config/permissions'
import {
  LoginAttempt,
  PasswordCredential,
  RecoveryChallenge,
  RefreshToken,
  RolePermission,
  SecurityPolicy,
  Session,
  User,
  UserRoleAssignment,
} from '../../entities'
import {
  AuthRefreshStatus,
  AuthSessionStatus,
  AuthUserStatus,
} from '../../entities/enums'
import type { Person } from '../../entities/core/Person'
import { AppError } from '../../utils/AppError'
import { hmacHex, normalizeEmail, sha256Hex } from '../../utils/crypto'
import { signAccessToken } from '../../utils/jwt'
import { auditService } from '../audit/audit.service'
import {
  createAccount,
  ensureDefaultAssociation,
  ensureRoleCatalog,
} from './bootstrap.service'
import type { LoginInput, RegisterInput } from './auth.schema'

// Hash falso para comparar cuando el correo no existe y así no filtrar tiempos.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('asocia-invalid-dummy-password', env.BCRYPT_ROUNDS)

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
const REFRESH_TOKEN_TTL_MS = SESSION_TTL_MS
const PASSWORD_RESET_PURPOSE = 'password_reset'
const PASSWORD_RESET_TTL_MS = 15 * 60 * 1000
const PASSWORD_RESET_MAX_ATTEMPTS = 5
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function secretsMatch(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)

  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  )
}

export type PublicUser = {
  id: string
  name: string
  email: string
  roles: string[]
  permissions: PermissionCode[]
  status: string
  createdAt: string
  associationId: string | null
  mustChangePassword: boolean
}

export type AuthSession = {
  accessToken: string
  refreshToken: string
  tokenType: 'Bearer'
  expiresIn: number
  refreshExpiresIn: number
  user: PublicUser
}

export type RequestMeta = {
  traceId?: string
  ipAddress?: string
  userAgent?: string
}

type Access = {
  roles: string[]
  permissions: PermissionCode[]
  associationId: string | null
}

function toPublicUser(
  user: User,
  person: Person | null,
  access: Access,
  mustChangePassword = false,
): PublicUser {
  const fullName = person
    ? `${person.givenNames} ${person.familyNames}`.trim()
    : ''

  return {
    id: user.id,
    name: fullName || user.username,
    email: user.emailNormalized ?? '',
    roles: access.roles,
    permissions: access.permissions,
    status: user.status,
    createdAt: user.createdAt.toISOString(),
    associationId: access.associationId,
    mustChangePassword,
  }
}

class AuthService {
  private users() {
    return AppDataSource.getRepository(User)
  }

  private credentials() {
    return AppDataSource.getRepository(PasswordCredential)
  }

  private sessions() {
    return AppDataSource.getRepository(Session)
  }

  private refreshTokens() {
    return AppDataSource.getRepository(RefreshToken)
  }

  private challenges() {
    return AppDataSource.getRepository(RecoveryChallenge)
  }

  private attempts() {
    return AppDataSource.getRepository(LoginAttempt)
  }

  private policies() {
    return AppDataSource.getRepository(SecurityPolicy)
  }

  async register(input: RegisterInput, meta: RequestMeta): Promise<AuthSession> {
    const email = normalizeEmail(input.email)

    const existing = await this.users().findOne({ where: { emailNormalized: email } })
    if (existing) {
      throw new AppError(409, 'EMAIL_ALREADY_REGISTERED', 'Ya existe una cuenta con ese correo.')
    }

    const passwordHash = await bcrypt.hash(input.password, env.BCRYPT_ROUNDS)

    const created = await AppDataSource.transaction(async (manager) => {
      const association = await ensureDefaultAssociation(manager)
      const roles = await ensureRoleCatalog(manager)
      const memberRole = roles.get('member')

      if (!memberRole) {
        throw new Error('No se pudo preparar el rol "member".')
      }

      const account = await createAccount(manager, {
        associationId: association.id,
        roleId: memberRole.id,
        fullName: input.name,
        email,
        passwordHash,
      })

      const access = await this.loadAccess(account.user.id, manager)

      return { ...account, access, associationId: association.id }
    })

    await auditService.record({
      associationId: created.associationId,
      actorUserId: created.user.id,
      actorRoles: created.access.roles,
      eventType: 'auth.register',
      entitySchema: 'auth',
      entityTable: 'users',
      entityId: created.user.id,
      after: {
        email,
        memberCode: created.member.memberCode,
        roles: created.access.roles,
      },
      requestId: meta.traceId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    })

    return this.createSession(
      created.user,
      created.person,
      created.access,
      created.associationId,
      meta,
    )
  }

  async login(input: LoginInput, meta: RequestMeta): Promise<AuthSession> {
    const rawIdentifier = (input.identifier ?? input.email ?? '').trim()
    const email = normalizeEmail(rawIdentifier)

    // Permite ingresar con correo o con la cédula/identificación guardada como
    // `username` al crear el socio desde el panel administrativo.
    const user = await this.users()
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.person', 'person')
      .where('user.email_normalized = :email', { email })
      .orWhere('LOWER(user.username) = :username', {
        username: rawIdentifier
          .toLowerCase()
          .replace(/[\s.\-]/g, ''),
      })
      .getOne()

    const credential = user
      ? await this.credentials().findOne({ where: { userId: user.id } })
      : null

    const passwordMatches = await bcrypt.compare(
      input.password,
      credential?.passwordHash ?? DUMMY_PASSWORD_HASH,
    )

    if (!user) {
      await this.recordAttempt({
        userId: null,
        email,
        success: false,
        reasonCode: 'invalid_credentials',
        meta,
      })

      await auditService.record({
        eventType: 'auth.login_failed',
        entitySchema: 'auth',
        entityTable: 'users',
        outcome: 'failure',
        reason: 'invalid_credentials',
        requestId: meta.traceId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      })

      throw new AppError(401, 'INVALID_CREDENTIALS', 'Correo o contraseña incorrectos.')
    }

    const access = await this.loadAccess(user.id)
    const policy = await this.loadPolicy(access.associationId)

    if (!passwordMatches || !credential) {
      const failedAttempts = user.failedAttempts + 1
      const maxAttempts = policy?.maxFailedLoginAttempts ?? 5
      const lockoutMinutes = policy?.lockoutMinutes ?? 15

      user.failedAttempts = failedAttempts
      if (failedAttempts >= maxAttempts) {
        user.lockedUntil = new Date(Date.now() + lockoutMinutes * 60_000)
      }

      await this.users().save(user)

      await this.recordAttempt({
        userId: user.id,
        email,
        success: false,
        reasonCode: 'invalid_credentials',
        meta,
      })

      await auditService.record({
        associationId: access.associationId,
        actorUserId: user.id,
        actorRoles: access.roles,
        eventType: 'auth.login_failed',
        entitySchema: 'auth',
        entityTable: 'users',
        entityId: user.id,
        outcome: 'failure',
        reason: 'invalid_credentials',
        after: { failedAttempts, lockedUntil: user.lockedUntil?.toISOString() ?? null },
        requestId: meta.traceId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      })

      throw new AppError(401, 'INVALID_CREDENTIALS', 'Correo o contraseña incorrectos.')
    }

    const now = new Date()

    if (user.lockedUntil && user.lockedUntil.getTime() > now.getTime()) {
      await this.recordAttempt({
        userId: user.id,
        email,
        success: false,
        reasonCode: 'account_locked',
        meta,
      })

      await auditService.record({
        associationId: access.associationId,
        actorUserId: user.id,
        actorRoles: access.roles,
        eventType: 'auth.login_rejected',
        entitySchema: 'auth',
        entityTable: 'users',
        entityId: user.id,
        outcome: 'denied',
        reason: 'account_locked',
        requestId: meta.traceId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      })

      throw new AppError(403, 'ACCOUNT_LOCKED', 'La cuenta está bloqueada temporalmente.')
    }

    if (user.status !== AuthUserStatus.ACTIVE) {
      await this.recordAttempt({
        userId: user.id,
        email,
        success: false,
        reasonCode: `user_status_${user.status}`,
        meta,
      })

      await auditService.record({
        associationId: access.associationId,
        actorUserId: user.id,
        actorRoles: access.roles,
        eventType: 'auth.login_rejected',
        entitySchema: 'auth',
        entityTable: 'users',
        entityId: user.id,
        outcome: 'denied',
        reason: `user_status_${user.status}`,
        requestId: meta.traceId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      })

      throw new AppError(403, 'USER_INACTIVE', 'La cuenta no está habilitada.')
    }

    if (!user.passwordLoginEnabled) {
      throw new AppError(403, 'PASSWORD_LOGIN_DISABLED', 'El acceso por contraseña está deshabilitado.')
    }

    user.failedAttempts = 0
    user.lockedUntil = null
    user.lastLoginAt = now
    await this.users().save(user)

    await this.recordAttempt({
      userId: user.id,
      email,
      success: true,
      reasonCode: null,
      meta,
    })

    await auditService.record({
      associationId: access.associationId,
      actorUserId: user.id,
      actorRoles: access.roles,
      eventType: 'auth.login',
      entitySchema: 'auth',
      entityTable: 'users',
      entityId: user.id,
      outcome: 'success',
      requestId: meta.traceId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    })

    return this.createSession(
      user,
      user.person,
      access,
      access.associationId,
      meta,
      credential.mustReset,
    )
  }

  async me(userId: string): Promise<PublicUser> {
    const user = await this.users().findOne({
      where: { id: userId },
      relations: { person: true },
    })

    if (!user) {
      throw new AppError(401, 'USER_NOT_FOUND', 'El usuario del token ya no existe.')
    }

    if (user.status !== AuthUserStatus.ACTIVE) {
      throw new AppError(403, 'USER_INACTIVE', 'La cuenta no está habilitada.')
    }

    const access = await this.loadAccess(user.id)
    const credential = await this.credentials().findOne({ where: { userId: user.id } })

    return toPublicUser(user, user.person, access, credential?.mustReset ?? false)
  }

  async forgotPassword(rawEmail: string, meta: RequestMeta): Promise<string | null> {
    const email = normalizeEmail(rawEmail)
    const user = await this.users().findOne({ where: { emailNormalized: email } })

    // La respuesta es siempre 204 para no revelar si el correo está registrado.
    // En entornos no productivos se devuelve además un token temporal para
    // pruebas y desarrollo; nunca se envía en producción.
    if (!user) {
      await auditService.record({
        eventType: 'auth.password_reset_requested',
        entitySchema: 'auth',
        entityTable: 'users',
        outcome: 'success',
        reason: 'account_not_found',
        requestId: meta.traceId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      })

      return null
    }

    const secret = randomBytes(32).toString('base64url')
    const challengeId = randomUUID()
    const now = new Date()

    await AppDataSource.transaction(async (manager) => {
      // Un solo desafío vigente por usuario: los anteriores quedan consumidos.
      await manager.update(
        RecoveryChallenge,
        {
          userId: user.id,
          purpose: PASSWORD_RESET_PURPOSE,
          consumedAt: IsNull(),
        },
        { consumedAt: now },
      )

      await manager.save(
        manager.create(RecoveryChallenge, {
          id: challengeId,
          userId: user.id,
          purpose: PASSWORD_RESET_PURPOSE,
          secretHmac: hmacHex(secret),
          expiresAt: new Date(now.getTime() + PASSWORD_RESET_TTL_MS),
          consumedAt: null,
          attempts: 0,
        }),
      )
    })

    await auditService.record({
      actorUserId: user.id,
      eventType: 'auth.password_reset_requested',
      entitySchema: 'auth',
      entityTable: 'users',
      entityId: user.id,
      outcome: 'success',
      reason: 'account_found',
      requestId: meta.traceId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    })

    return `${challengeId}.${secret}`
  }

  async resetPassword(
    rawToken: string,
    newPassword: string,
    meta: RequestMeta,
  ): Promise<void> {
    const separator = rawToken.indexOf('.')
    const challengeId = separator > 0 ? rawToken.slice(0, separator) : ''
    const secret = separator > 0 ? rawToken.slice(separator + 1) : ''

    if (!UUID_PATTERN.test(challengeId) || !secret) {
      throw new AppError(422, 'INVALID_RESET_TOKEN', 'El token de restablecimiento no es válido.')
    }

    const challenge = await this.challenges().findOne({
      where: { id: challengeId },
    })

    if (!challenge || challenge.purpose !== PASSWORD_RESET_PURPOSE) {
      throw new AppError(422, 'INVALID_RESET_TOKEN', 'El token de restablecimiento no es válido.')
    }

    const now = new Date()

    if (challenge.consumedAt) {
      throw new AppError(422, 'RESET_TOKEN_USED', 'El token de restablecimiento ya fue utilizado.')
    }

    if (challenge.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(422, 'RESET_TOKEN_EXPIRED', 'El token de restablecimiento expiró.')
    }

    if (challenge.attempts >= PASSWORD_RESET_MAX_ATTEMPTS) {
      throw new AppError(422, 'RESET_TOKEN_LOCKED', 'El token de restablecimiento quedó bloqueado.')
    }

    if (!secretsMatch(hmacHex(secret), challenge.secretHmac)) {
      challenge.attempts += 1
      await this.challenges().save(challenge)

      await auditService.record({
        actorUserId: challenge.userId,
        eventType: 'auth.password_reset_failed',
        entitySchema: 'auth',
        entityTable: 'recovery_challenges',
        entityId: challenge.id,
        outcome: 'failure',
        reason: 'invalid_token',
        requestId: meta.traceId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      })

      throw new AppError(422, 'INVALID_RESET_TOKEN', 'El token de restablecimiento no es válido.')
    }

    const passwordHash = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS)

    const user = await AppDataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RecoveryChallenge, {
        where: { id: challengeId },
        lock: { mode: 'pessimistic_write' },
      })

      if (!locked || locked.purpose !== PASSWORD_RESET_PURPOSE) {
        throw new AppError(422, 'INVALID_RESET_TOKEN', 'El token de restablecimiento no es válido.')
      }

      if (locked.consumedAt) {
        throw new AppError(422, 'RESET_TOKEN_USED', 'El token de restablecimiento ya fue utilizado.')
      }

      if (locked.expiresAt.getTime() <= Date.now()) {
        throw new AppError(422, 'RESET_TOKEN_EXPIRED', 'El token de restablecimiento expiró.')
      }

      const targetUser = await manager.findOne(User, { where: { id: locked.userId } })

      if (!targetUser) {
        throw new AppError(422, 'INVALID_RESET_TOKEN', 'El token de restablecimiento no es válido.')
      }

      const credential = await manager.findOne(PasswordCredential, {
        where: { userId: targetUser.id },
      })

      if (!credential) {
        throw new AppError(
          400,
          'PASSWORD_LOGIN_DISABLED',
          'La cuenta no tiene acceso por contraseña habilitado.',
        )
      }

      credential.passwordHash = passwordHash
      credential.changedAt = now
      credential.mustReset = false
      await manager.save(credential)

      targetUser.credentialsChangedAt = now
      targetUser.tokensValidAfter = now
      targetUser.failedAttempts = 0
      targetUser.lockedUntil = null
      await manager.save(targetUser)

      locked.consumedAt = now
      await manager.save(locked)

      await this.revokeAllSessions(manager, targetUser.id, 'password_reset', now)

      return targetUser
    })

    const access = await this.loadAccess(user.id)

    await auditService.record({
      associationId: access.associationId,
      actorUserId: user.id,
      actorRoles: access.roles,
      eventType: 'auth.password_reset_completed',
      entitySchema: 'auth',
      entityTable: 'users',
      entityId: user.id,
      outcome: 'success',
      requestId: meta.traceId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    })
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string,
    sessionId: string | undefined,
    meta: RequestMeta,
  ): Promise<number> {
    const user = await this.users().findOne({
      where: { id: userId },
      relations: { person: true },
    })

    if (!user) {
      throw new AppError(401, 'USER_NOT_FOUND', 'El usuario del token ya no existe.')
    }

    if (user.status !== AuthUserStatus.ACTIVE) {
      throw new AppError(403, 'USER_INACTIVE', 'La cuenta no está habilitada.')
    }

    const credential = await this.credentials().findOne({ where: { userId } })

    if (!credential) {
      throw new AppError(
        400,
        'PASSWORD_LOGIN_DISABLED',
        'La cuenta no tiene acceso por contraseña habilitado.',
      )
    }

    const access = await this.loadAccess(user.id)
    const matches = await bcrypt.compare(currentPassword, credential.passwordHash)

    if (!matches) {
      await auditService.record({
        associationId: access.associationId,
        actorUserId: user.id,
        actorRoles: access.roles,
        eventType: 'auth.password_change_failed',
        entitySchema: 'auth',
        entityTable: 'users',
        entityId: user.id,
        outcome: 'failure',
        reason: 'invalid_current_password',
        requestId: meta.traceId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      })

      throw new AppError(422, 'INVALID_CURRENT_PASSWORD', 'La contraseña actual no es correcta.')
    }

    if (currentPassword === newPassword) {
      throw new AppError(
        422,
        'PASSWORD_UNCHANGED',
        'La nueva contraseña debe ser diferente de la actual.',
      )
    }

    const passwordHash = await bcrypt.hash(newPassword, env.BCRYPT_ROUNDS)
    const now = new Date()

    const revokedSessions = await AppDataSource.transaction(async (manager) => {
      const currentCredential = await manager.findOne(PasswordCredential, {
        where: { userId },
      })

      if (!currentCredential) {
        throw new AppError(
          400,
          'PASSWORD_LOGIN_DISABLED',
          'La cuenta no tiene acceso por contraseña habilitado.',
        )
      }

      currentCredential.passwordHash = passwordHash
      currentCredential.changedAt = now
      currentCredential.mustReset = false
      await manager.save(currentCredential)

      const currentUser = await manager.findOne(User, { where: { id: userId } })

      if (!currentUser) {
        throw new AppError(401, 'USER_NOT_FOUND', 'El usuario del token ya no existe.')
      }

      currentUser.credentialsChangedAt = now
      currentUser.tokensValidAfter = now
      await manager.save(currentUser)

      const sessions = await manager.find(Session, {
        where: { userId, status: AuthSessionStatus.ACTIVE },
      })
      const otherSessions = sessions.filter((session) => session.id !== sessionId)

      for (const other of otherSessions) {
        other.status = AuthSessionStatus.REVOKED
        other.revokedAt = now
        other.revokedReason = 'password_changed'
      }

      if (otherSessions.length > 0) {
        await manager.save(otherSessions)
        await manager
          .createQueryBuilder()
          .update(RefreshToken)
          .set({ status: AuthRefreshStatus.REVOKED, revokedAt: now })
          .where('session_id IN (:...sessionIds)', {
            sessionIds: otherSessions.map((session) => session.id),
          })
          .andWhere('status IN (:...statuses)', {
            statuses: [AuthRefreshStatus.ACTIVE, AuthRefreshStatus.ROTATED],
          })
          .execute()
      }

      return otherSessions.length
    })

    await auditService.record({
      associationId: access.associationId,
      actorUserId: user.id,
      actorRoles: access.roles,
      eventType: 'auth.password_changed',
      entitySchema: 'auth',
      entityTable: 'users',
      entityId: user.id,
      outcome: 'success',
      after: { revokedOtherSessions: revokedSessions },
      requestId: meta.traceId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    })

    return revokedSessions
  }

  async refresh(rawRefreshToken: string | undefined, meta: RequestMeta): Promise<AuthSession> {
    const token = rawRefreshToken?.trim()

    if (!token) {
      throw new AppError(401, 'REFRESH_TOKEN_REQUIRED', 'Debes enviar un refresh token.')
    }

    const stored = await this.refreshTokens().findOne({
      where: { tokenHmac: hmacHex(token) },
    })

    if (!stored) {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'El refresh token no es válido.')
    }

    const now = new Date()

    if (stored.status !== AuthRefreshStatus.ACTIVE || stored.revokedAt || stored.rotatedAt) {
      await this.revokeRefreshFamily(stored, 'refresh_token_reuse', meta)
      throw new AppError(
        401,
        'SESSION_REVOKED',
        'La sesión fue revocada por reutilización de un refresh token.',
      )
    }

    if (stored.expiresAt.getTime() <= now.getTime()) {
      await this.refreshTokens().update(
        { id: stored.id },
        { status: AuthRefreshStatus.EXPIRED },
      )

      throw new AppError(401, 'REFRESH_TOKEN_EXPIRED', 'El refresh token expiró.')
    }

    const rotated = await AppDataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RefreshToken, {
        where: { id: stored.id },
        lock: { mode: 'pessimistic_write' },
      })

      if (!locked) {
        return { kind: 'invalid' as const }
      }

      if (
        locked.status !== AuthRefreshStatus.ACTIVE ||
        locked.revokedAt ||
        locked.rotatedAt
      ) {
        return { kind: 'reuse' as const, token: locked }
      }

      const session = await manager.findOne(Session, {
        where: { id: locked.sessionId },
        lock: { mode: 'pessimistic_write' },
      })

      if (
        !session ||
        session.status !== AuthSessionStatus.ACTIVE ||
        session.revokedAt ||
        session.expiresAt.getTime() <= now.getTime()
      ) {
        return { kind: 'session_inactive' as const }
      }

      const user = await manager.findOne(User, {
        where: { id: session.userId },
        relations: { person: true },
      })

      if (!user || user.status !== AuthUserStatus.ACTIVE) {
        return { kind: 'user_inactive' as const }
      }

      const credential = await manager.findOne(PasswordCredential, {
        where: { userId: user.id },
      })

      locked.status = AuthRefreshStatus.ROTATED
      locked.rotatedAt = now
      await manager.save(locked)

      const access = await this.loadAccess(user.id, manager)
      const issued = await this.issueRefreshToken(manager, {
        sessionId: session.id,
        familyId: locked.familyId,
        parentTokenId: locked.id,
      })

      session.lastSeenAt = now
      await manager.save(session)

      return {
        kind: 'ok' as const,
        user,
        session,
        access,
        refreshToken: issued.token,
        mustChangePassword: credential?.mustReset ?? false,
      }
    })

    if (rotated.kind === 'reuse') {
      await this.revokeRefreshFamily(rotated.token, 'refresh_token_reuse', meta)
      throw new AppError(
        401,
        'SESSION_REVOKED',
        'La sesión fue revocada por reutilización de un refresh token.',
      )
    }

    if (rotated.kind === 'session_inactive' || rotated.kind === 'user_inactive') {
      throw new AppError(401, 'SESSION_REVOKED', 'La sesión ya no está activa.')
    }

    if (rotated.kind === 'invalid') {
      throw new AppError(401, 'INVALID_REFRESH_TOKEN', 'El refresh token no es válido.')
    }

    const { accessToken, expiresIn } = signAccessToken({
      id: rotated.user.id,
      email: rotated.user.emailNormalized ?? '',
      roles: rotated.access.roles,
      sessionId: rotated.session.id,
      associationId: rotated.access.associationId ?? rotated.session.associationId,
    })

    await auditService.record({
      associationId: rotated.access.associationId ?? rotated.session.associationId,
      actorUserId: rotated.user.id,
      actorRoles: rotated.access.roles,
      eventType: 'auth.token_refreshed',
      entitySchema: 'auth',
      entityTable: 'refresh_tokens',
      entityId: rotated.session.id,
      outcome: 'success',
      requestId: meta.traceId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    })

    return {
      accessToken,
      refreshToken: rotated.refreshToken,
      tokenType: 'Bearer',
      expiresIn,
      refreshExpiresIn: Math.floor(REFRESH_TOKEN_TTL_MS / 1000),
      user: toPublicUser(
        rotated.user,
        rotated.user.person,
        rotated.access,
        rotated.mustChangePassword,
      ),
    }
  }

  async logout(sessionId: string | undefined, meta?: RequestMeta): Promise<void> {
    if (!sessionId) return

    const now = new Date()
    const session = await this.sessions().findOne({ where: { id: sessionId } })

    await AppDataSource.transaction(async (manager) => {
      await manager.update(
        Session,
        { id: sessionId },
        {
          status: AuthSessionStatus.REVOKED,
          revokedAt: now,
          revokedReason: 'user_logout',
        },
      )

      await manager
        .createQueryBuilder()
        .update(RefreshToken)
        .set({ status: AuthRefreshStatus.REVOKED, revokedAt: now })
        .where('session_id = :sessionId', { sessionId })
        .andWhere('status IN (:...statuses)', {
          statuses: [AuthRefreshStatus.ACTIVE, AuthRefreshStatus.ROTATED],
        })
        .execute()
    })

    if (session) {
      await auditService.record({
        associationId: session.associationId,
        actorUserId: session.userId,
        eventType: 'auth.logout',
        entitySchema: 'auth',
        entityTable: 'sessions',
        entityId: session.id,
        outcome: 'success',
        requestId: meta?.traceId ?? null,
        ipAddress: meta?.ipAddress ?? null,
        userAgent: meta?.userAgent ?? null,
      })
    }
  }

  private async revokeRefreshFamily(
    token: RefreshToken,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const now = new Date()

    const session = await AppDataSource.transaction(async (manager) => {
      const locked = await manager.findOne(RefreshToken, {
        where: { id: token.id },
        lock: { mode: 'pessimistic_write' },
      })
      const target = locked ?? token

      target.status = AuthRefreshStatus.REUSED
      target.reuseDetectedAt = now
      await manager.save(target)

      await manager
        .createQueryBuilder()
        .update(RefreshToken)
        .set({ status: AuthRefreshStatus.REVOKED, revokedAt: now })
        .where('family_id = :familyId', { familyId: target.familyId })
        .andWhere('id != :tokenId', { tokenId: target.id })
        .andWhere('status IN (:...statuses)', {
          statuses: [AuthRefreshStatus.ACTIVE, AuthRefreshStatus.ROTATED],
        })
        .execute()

      const currentSession = await manager.findOne(Session, {
        where: { id: target.sessionId },
      })

      if (currentSession) {
        currentSession.status = AuthSessionStatus.REVOKED
        currentSession.revokedAt = now
        currentSession.revokedReason = reason
        await manager.save(currentSession)
      }

      return currentSession
    })

    await auditService.record({
      associationId: session?.associationId ?? null,
      actorUserId: session?.userId ?? null,
      eventType: 'auth.refresh_token_reuse_detected',
      entitySchema: 'auth',
      entityTable: 'refresh_tokens',
      entityId: token.id,
      outcome: 'denied',
      reason,
      requestId: meta.traceId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    })
  }

  private async revokeAllSessions(
    manager: EntityManager,
    userId: string,
    reason: string,
    now: Date,
  ): Promise<void> {
    const sessions = await manager.find(Session, {
      where: { userId, status: AuthSessionStatus.ACTIVE },
    })

    if (sessions.length === 0) return

    for (const session of sessions) {
      session.status = AuthSessionStatus.REVOKED
      session.revokedAt = now
      session.revokedReason = reason
    }

    await manager.save(sessions)
    await manager
      .createQueryBuilder()
      .update(RefreshToken)
      .set({ status: AuthRefreshStatus.REVOKED, revokedAt: now })
      .where('session_id IN (:...sessionIds)', {
        sessionIds: sessions.map((session) => session.id),
      })
      .andWhere('status IN (:...statuses)', {
        statuses: [AuthRefreshStatus.ACTIVE, AuthRefreshStatus.ROTATED],
      })
      .execute()
  }

  private async issueRefreshToken(
    manager: EntityManager,
    input: { sessionId: string; familyId: string; parentTokenId: string | null },
  ): Promise<{ token: string; row: RefreshToken }> {
    const token = randomBytes(32).toString('base64url')
    const now = new Date()
    const row = manager.create(RefreshToken, {
      sessionId: input.sessionId,
      parentTokenId: input.parentTokenId,
      familyId: input.familyId,
      tokenHmac: hmacHex(token),
      jwtJti: null,
      status: AuthRefreshStatus.ACTIVE,
      issuedAt: now,
      expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
      rotatedAt: null,
      revokedAt: null,
      reuseDetectedAt: null,
    })

    await manager.save(row)

    return { token, row }
  }


  private async loadAccess(
    userId: string,
    manager: EntityManager = AppDataSource.manager,
  ): Promise<Access> {
    const assignments = await manager.find(UserRoleAssignment, {
      where: {
        userId,
        revokedAt: IsNull(),
        expiresAt: Or(IsNull(), MoreThan(new Date())),
      },
      relations: { role: true },
      order: { grantedAt: 'ASC' },
    })

    const roles = [...new Set(assignments.map((assignment) => assignment.role.code))]
    const roleIds = [...new Set(assignments.map((assignment) => assignment.roleId))]
    const associationId = assignments.find((assignment) => assignment.associationId)?.associationId ?? null

    let permissions: PermissionCode[] = []

    if (roleIds.length > 0) {
      const links = await manager.find(RolePermission, {
        where: { roleId: In(roleIds) },
        relations: { permission: true },
      })

      permissions = [
        ...new Set(links.map((link) => link.permission.code as PermissionCode)),
      ]
    }

    if (permissions.length === 0) {
      permissions = permissionsForRoles(roles)
    }

    return { roles, permissions, associationId }
  }

  private async loadPolicy(associationId: string | null): Promise<SecurityPolicy | null> {
    if (!associationId) return null

    return this.policies().findOne({ where: { associationId } })
  }

  private async recordAttempt(input: {
    userId: string | null
    email: string
    success: boolean
    reasonCode: string | null
    meta: RequestMeta
  }): Promise<void> {
    try {
      await this.attempts().save(
        this.attempts().create({
          userId: input.userId,
          identifierHmac: hmacHex(input.email),
          ipHmac: input.meta.ipAddress ? hmacHex(input.meta.ipAddress) : null,
          success: input.success,
          reasonCode: input.reasonCode,
          attemptedAt: new Date(),
        }),
      )
    } catch (error) {
      logger.error({ err: error }, 'login_attempt_write_failed')
    }
  }

  private async createSession(
    user: User,
    person: Person | null,
    access: Access,
    associationId: string | null,
    meta: RequestMeta,
    mustChangePassword = false,
  ): Promise<AuthSession> {
    const now = new Date()

    const { session, refreshToken } = await AppDataSource.transaction(async (manager) => {
      const createdSession = await manager.save(
        manager.create(Session, {
          userId: user.id,
          associationId,
          status: AuthSessionStatus.ACTIVE,
          deviceLabel: meta.userAgent ? meta.userAgent.slice(0, 120) : null,
          deviceFingerprintHmac: null,
          ipHmac: meta.ipAddress ? hmacHex(meta.ipAddress) : null,
          userAgentHash: meta.userAgent ? sha256Hex(meta.userAgent) : null,
          lastSeenAt: now,
          expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
          revokedAt: null,
          revokedReason: null,
        }),
      )

      const issued = await this.issueRefreshToken(manager, {
        sessionId: createdSession.id,
        familyId: randomUUID(),
        parentTokenId: null,
      })

      return { session: createdSession, refreshToken: issued.token }
    })

    const { accessToken, expiresIn } = signAccessToken({
      id: user.id,
      email: user.emailNormalized ?? '',
      roles: access.roles,
      sessionId: session.id,
      associationId,
    })

    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn,
      refreshExpiresIn: Math.floor(REFRESH_TOKEN_TTL_MS / 1000),
      user: toPublicUser(user, person, access, mustChangePassword),
    }
  }
}

export const authService = new AuthService()
