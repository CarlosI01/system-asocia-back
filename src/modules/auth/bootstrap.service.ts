import { randomBytes } from 'node:crypto'
import type { EntityManager } from 'typeorm'
import {
  Association,
  Member,
  PasswordCredential,
  Permission,
  Person,
  PersonContact,
  Role,
  RolePermission,
  User,
  UserRoleAssignment,
} from '../../entities'
import { AuthUserStatus, CoreMemberStatus } from '../../entities/enums'
import {
  PERMISSIONS,
  ROLE_CODES,
  ROLE_PERMISSIONS,
  type RoleCode,
} from '../../config/permissions'
import { encryptPii, hmacHex, normalizeEmail } from '../../utils/crypto'

export const DEFAULT_ASSOCIATION_CODE = 'ASOCIA'

const ROLE_DEFINITIONS: Record<RoleCode, { displayName: string; description: string }> = {
  admin: { displayName: 'Administrador', description: 'Administración general de la asociación.' },
  president: { displayName: 'Presidente', description: 'Presidencia del consejo directivo.' },
  vice_president: { displayName: 'Vicepresidente', description: 'Vicepresidencia del consejo directivo.' },
  treasurer: { displayName: 'Tesorero', description: 'Tesorería, aportaciones y cobros.' },
  secretary: { displayName: 'Secretario', description: 'Secretaría, actas y asistencia.' },
  credit_committee: { displayName: 'Comité de crédito', description: 'Aprobación de solicitudes de crédito.' },
  credit_officer: { displayName: 'Responsable de Créditos', description: 'Evaluación y recomendación de créditos.' },
  auditor: { displayName: 'Fiscalizador', description: 'Fiscalización y consulta de reportes.' },
  auditor_contador: {
    displayName: 'Auditor contador / Junta de Vigilancia',
    description: 'Consulta de movimientos, balances y reportes sin permisos de edición.',
  },
  member: { displayName: 'Socio', description: 'Socio de la asociación.' },
}

/**
 * Garantiza la asociación base. La BD de desarrollo está vacía, así que el
 * primer registro crea la asociación por defecto de forma idempotente.
 */
export async function ensureDefaultAssociation(manager: EntityManager): Promise<Association> {
  const existing = await manager.findOne(Association, {
    where: { code: DEFAULT_ASSOCIATION_CODE },
  })

  if (existing) return existing

  const association = manager.create(Association, {
    code: DEFAULT_ASSOCIATION_CODE,
    legalName: 'Asociación de Ahorro y Crédito ASOCIA',
    displayName: 'ASOCIA',
    timezone: 'America/Guayaquil',
    currency: 'USD',
    status: 'active',
  })

  return manager.save(association)
}

/**
 * Siembra (idempotente) los 10 roles y 28 permisos del contrato del frontend,
 * junto con la matriz auth.role_permissions.
 */
export async function ensureRoleCatalog(manager: EntityManager): Promise<Map<string, Role>> {
  const permissions = new Map<string, Permission>()

  for (const code of PERMISSIONS) {
    let permission = await manager.findOne(Permission, { where: { code } })

    if (!permission) {
      permission = await manager.save(
        manager.create(Permission, { code, description: code }),
      )
    }

    permissions.set(code, permission)
  }

  const roles = new Map<string, Role>()

  for (const code of ROLE_CODES) {
    let role = await manager.findOne(Role, { where: { code } })

    if (!role) {
      const definition = ROLE_DEFINITIONS[code]
      role = await manager.save(
        manager.create(Role, {
          code,
          displayName: definition.displayName,
          description: definition.description,
          isSystem: true,
        }),
      )
    }

    roles.set(code, role)

    for (const permissionCode of ROLE_PERMISSIONS[code]) {
      const permission = permissions.get(permissionCode)
      if (!permission) continue

      const existing = await manager.findOne(RolePermission, {
        where: { roleId: role.id, permissionId: permission.id },
      })

      if (!existing) {
        await manager.save(
          manager.create(RolePermission, {
            roleId: role.id,
            permissionId: permission.id,
            assignedAt: new Date(),
          }),
        )
      }
    }
  }

  return roles
}

export function splitFullName(fullName: string): { givenNames: string; familyNames: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean)

  if (parts.length === 0) {
    return { givenNames: fullName.trim() || 'Socio', familyNames: '' }
  }

  if (parts.length === 1) {
    return { givenNames: parts[0] ?? fullName.trim(), familyNames: '' }
  }

  const familyNames = parts[parts.length - 1] ?? ''
  const givenNames = parts.slice(0, -1).join(' ')

  return { givenNames, familyNames }
}

async function uniqueUsername(manager: EntityManager, email: string): Promise<string> {
  const localPart = email.split('@')[0] ?? 'user'
  const base =
    localPart
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '')
      .slice(0, 80) || 'user'

  let candidate = base

  while (await manager.findOne(User, { where: { username: candidate } })) {
    candidate = `${base}-${randomBytes(3).toString('hex')}`
  }

  return candidate
}

async function nextMemberCode(manager: EntityManager, associationId: string): Promise<string> {
  const total = await manager.count(Member, { where: { associationId } })
  let sequence = total + 1

  for (;;) {
    const code = `AS-${String(sequence).padStart(3, '0')}`
    const exists = await manager.findOne(Member, {
      where: { associationId, memberCode: code },
    })

    if (!exists) return code
    sequence += 1
  }
}

export type CreateAccountInput = {
  associationId: string
  roleId: string
  fullName: string
  email: string
  passwordHash: string
  status?: AuthUserStatus
  joinedOn?: string
}

export type CreatedAccount = {
  user: User
  person: Person
  member: Member
  assignment: UserRoleAssignment
}

/**
 * Crea persona + contacto + socio + usuario + credencial + rol en una sola
 * transacción. Lo usan tanto el registro público como el seed.
 */
export async function createAccount(
  manager: EntityManager,
  input: CreateAccountInput,
): Promise<CreatedAccount> {
  const email = normalizeEmail(input.email)
  const { givenNames, familyNames } = splitFullName(input.fullName)
  const now = new Date()

  const person = await manager.save(
    manager.create(Person, { givenNames, familyNames }),
  )

  await manager.save(
    manager.create(PersonContact, {
      personId: person.id,
      kind: 'email',
      valueCiphertext: encryptPii(email),
      lookupHmac: hmacHex(email),
      verifiedAt: now,
      isPrimary: true,
    }),
  )

  const member = await manager.save(
    manager.create(Member, {
      associationId: input.associationId,
      personId: person.id,
      memberCode: await nextMemberCode(manager, input.associationId),
      joinedOn: input.joinedOn ?? now.toISOString().slice(0, 10),
      status: CoreMemberStatus.ACTIVE,
      statusSince: now,
      endedOn: null,
    }),
  )

  const user = await manager.save(
    manager.create(User, {
      personId: person.id,
      username: await uniqueUsername(manager, email),
      emailNormalized: email,
      status: input.status ?? AuthUserStatus.ACTIVE,
      passwordLoginEnabled: true,
      failedAttempts: 0,
      lockedUntil: null,
      credentialsChangedAt: now,
      tokensValidAfter: now,
      lastLoginAt: null,
    }),
  )

  await manager.save(
    manager.create(PasswordCredential, {
      userId: user.id,
      passwordHash: input.passwordHash,
      changedAt: now,
      mustReset: false,
    }),
  )

  const assignment = await manager.save(
    manager.create(UserRoleAssignment, {
      userId: user.id,
      associationId: input.associationId,
      roleId: input.roleId,
      grantedBy: null,
      grantedAt: now,
      revokedAt: null,
      expiresAt: null,
    }),
  )

  return { user, person, member, assignment }
}
