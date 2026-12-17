import { In, IsNull, MoreThan, Or } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  permissionsForRoles,
  type Permission as PermissionCode,
} from '../../config/permissions'
import { Member, RolePermission, User, UserRoleAssignment } from '../../entities'

export type EffectiveAccess = {
  roles: string[]
  permissions: PermissionCode[]
  associationId: string | null
  isAdmin: boolean
}

/**
 * Resuelve roles y permisos efectivos desde la base, no desde el token.
 * Si el token trae asociación (`aid`), el RBAC se limita a esa asociación.
 */
export async function loadEffectiveAccess(
  userId: string,
  associationId: string | null,
): Promise<EffectiveAccess> {
  const assignments = await AppDataSource.getRepository(UserRoleAssignment).find({
    where: {
      userId,
      revokedAt: IsNull(),
      expiresAt: Or(IsNull(), MoreThan(new Date())),
    },
    relations: { role: true },
  })

  const scoped = associationId
    ? assignments.filter((assignment) => assignment.associationId === associationId)
    : assignments

  const roles = [...new Set(scoped.map((assignment) => assignment.role.code))]
  const roleIds = [...new Set(scoped.map((assignment) => assignment.roleId))]

  let permissions: PermissionCode[] = []

  if (roleIds.length > 0) {
    const links = await AppDataSource.getRepository(RolePermission).find({
      where: { roleId: In(roleIds) },
      relations: { permission: true },
    })

    permissions = [
      ...new Set(links.map((link) => link.permission.code as PermissionCode)),
    ]
  }

  // Fallback de desarrollo si el catálogo de permisos aún no fue sembrado.
  if (permissions.length === 0) {
    permissions = permissionsForRoles(roles)
  }

  return {
    roles,
    permissions,
    associationId,
    isAdmin: roles.includes('admin'),
  }
}

/** El rol admin es comodín: pasa cualquier verificación de permisos. */
export function hasPermission(access: EffectiveAccess, permission: PermissionCode): boolean {
  return access.isAdmin || access.permissions.includes(permission)
}

export function hasAnyPermission(
  access: EffectiveAccess,
  permissions: PermissionCode[],
): boolean {
  return access.isAdmin || permissions.some((permission) => access.permissions.includes(permission))
}

export function hasAllPermissions(
  access: EffectiveAccess,
  permissions: PermissionCode[],
): boolean {
  return access.isAdmin || permissions.every((permission) => access.permissions.includes(permission))
}

/**
 * Traduce el usuario autenticado a su fila en core.members.
 * El vínculo es auth.users.person_id -> core.members.person_id.
 */
export async function findMemberIdForUser(
  userId: string,
  associationId: string | null,
): Promise<string | null> {
  const user = await AppDataSource.getRepository(User).findOne({
    where: { id: userId },
    select: { id: true, personId: true },
  })

  if (!user?.personId) return null

  const member = await AppDataSource.getRepository(Member).findOne({
    where: {
      personId: user.personId,
      ...(associationId ? { associationId } : {}),
    },
    select: { id: true },
  })

  return member?.id ?? null
}
