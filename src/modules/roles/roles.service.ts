import { In, IsNull, MoreThan, Or } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  Member,
  Permission,
  Role,
  RolePermission,
  User,
  UserRoleAssignment,
} from '../../entities'
import { AppError } from '../../utils/AppError'
import { auditService } from '../audit/audit.service'
import type { AuditContext } from '../audit/audit.context'
import type { SetMemberRolesInput } from './roles.schema'

export type RoleSummary = {
  id: string
  code: string
  displayName: string
  description: string | null
  isSystem: boolean
  permissions: string[]
  assignedUsers: number
}

export type PermissionSummary = {
  id: string
  code: string
  description: string | null
}

export type MemberRoleSummary = {
  member: {
    id: string
    memberCode: string
    name: string
    status: string
  }
  user: {
    id: string
    username: string
    email: string
    status: string
  }
  roles: Array<{
    id: string
    code: string
    displayName: string
    isSystem: boolean
  }>
  permissions: string[]
}

function activeAssignmentWhere(userId: string, associationId: string) {
  return {
    userId,
    associationId,
    revokedAt: IsNull(),
    expiresAt: Or(IsNull(), MoreThan(new Date())),
  }
}

class RolesService {
  async listRoles(associationId: string): Promise<RoleSummary[]> {
    const [roles, links, assignmentRows] = await Promise.all([
      AppDataSource.getRepository(Role).find({ order: { code: 'ASC' } }),
      AppDataSource.getRepository(RolePermission).find({
        relations: { permission: true },
      }),
      AppDataSource.getRepository(UserRoleAssignment)
        .createQueryBuilder('assignment')
        .select('assignment.role_id', 'roleId')
        .addSelect('COUNT(DISTINCT assignment.user_id)', 'users')
        .where('assignment.association_id = :associationId', { associationId })
        .andWhere('assignment.revoked_at IS NULL')
        .andWhere('(assignment.expires_at IS NULL OR assignment.expires_at > NOW())')
        .groupBy('assignment.role_id')
        .getRawMany<{ roleId: string; users: string }>(),
    ])

    const permissionsByRole = new Map<string, string[]>()

    for (const link of links) {
      const current = permissionsByRole.get(link.roleId) ?? []
      current.push(link.permission.code)
      permissionsByRole.set(link.roleId, current)
    }

    const usersByRole = new Map(
      assignmentRows.map((row) => [row.roleId, Number(row.users)]),
    )

    return roles.map((role) => ({
      id: role.id,
      code: role.code,
      displayName: role.displayName,
      description: role.description,
      isSystem: role.isSystem,
      permissions: (permissionsByRole.get(role.id) ?? []).sort(),
      assignedUsers: usersByRole.get(role.id) ?? 0,
    }))
  }

  async listPermissions(): Promise<PermissionSummary[]> {
    const permissions = await AppDataSource.getRepository(Permission).find({
      order: { code: 'ASC' },
    })

    return permissions.map((permission) => ({
      id: permission.id,
      code: permission.code,
      description: permission.description,
    }))
  }

  async getMemberRoles(memberId: string, associationId: string): Promise<MemberRoleSummary> {
    const member = await AppDataSource.getRepository(Member).findOne({
      where: { id: memberId, associationId },
      relations: { person: true },
    })

    if (!member) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    const user = await AppDataSource.getRepository(User).findOne({
      where: { personId: member.personId },
    })

    if (!user) {
      throw new AppError(
        404,
        'MEMBER_USER_NOT_FOUND',
        'El socio no tiene un usuario de sistema asociado.',
      )
    }

    const assignments = await AppDataSource.getRepository(UserRoleAssignment).find({
      where: activeAssignmentWhere(user.id, associationId),
      relations: { role: true },
      order: { grantedAt: 'ASC' },
    })

    const roleMap = new Map<string, Role>()
    for (const assignment of assignments) roleMap.set(assignment.role.id, assignment.role)

    const roleIds = [...roleMap.keys()]
    const permissions =
      roleIds.length === 0
        ? []
        : [
            ...new Set(
              (
                await AppDataSource.getRepository(RolePermission).find({
                  where: { roleId: In(roleIds) },
                  relations: { permission: true },
                })
              ).map((link) => link.permission.code),
            ),
          ].sort()

    return {
      member: {
        id: member.id,
        memberCode: member.memberCode,
        name: `${member.person.givenNames} ${member.person.familyNames}`.trim(),
        status: member.status,
      },
      user: {
        id: user.id,
        username: user.username,
        email: user.emailNormalized ?? '',
        status: user.status,
      },
      roles: [...roleMap.values()]
        .sort((left, right) => left.code.localeCompare(right.code))
        .map((role) => ({
          id: role.id,
          code: role.code,
          displayName: role.displayName,
          isSystem: role.isSystem,
        })),
      permissions,
    }
  }

  async setMemberRoles(
    memberId: string,
    associationId: string,
    input: SetMemberRolesInput,
    context: AuditContext,
  ): Promise<MemberRoleSummary> {
    const member = await AppDataSource.getRepository(Member).findOne({
      where: { id: memberId, associationId },
    })

    if (!member) {
      throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
    }

    const user = await AppDataSource.getRepository(User).findOne({
      where: { personId: member.personId },
    })

    if (!user) {
      throw new AppError(
        404,
        'MEMBER_USER_NOT_FOUND',
        'El socio no tiene un usuario de sistema asociado.',
      )
    }

    const candidateRoles = await this.resolveRoles(input)
    const currentAssignments = await AppDataSource.getRepository(UserRoleAssignment).find({
      where: activeAssignmentWhere(user.id, associationId),
      relations: { role: true },
    })

    const currentCodes = [...new Set(currentAssignments.map((item) => item.role.code))].sort()
    const nextCodes = candidateRoles.map((role) => role.code).sort()
    const actorIsAdmin = context.actorRoles.includes('admin')

    if (
      !actorIsAdmin &&
      (currentCodes.includes('admin') || nextCodes.includes('admin'))
    ) {
      throw new AppError(
        403,
        'ADMIN_ROLE_REQUIRED',
        'Solo un administrador puede asignar o retirar el rol admin.',
      )
    }

    if (currentCodes.includes('admin') && !nextCodes.includes('admin')) {
      const otherAdmins = await AppDataSource.getRepository(UserRoleAssignment)
        .createQueryBuilder('assignment')
        .innerJoin('assignment.role', 'role')
        .where('assignment.association_id = :associationId', { associationId })
        .andWhere('assignment.user_id != :userId', { userId: user.id })
        .andWhere('assignment.revoked_at IS NULL')
        .andWhere('(assignment.expires_at IS NULL OR assignment.expires_at > NOW())')
        .andWhere('role.code = :adminCode', { adminCode: 'admin' })
        .getCount()

      if (otherAdmins === 0) {
        throw new AppError(
          409,
          'LAST_ADMIN_ROLE',
          'No se puede retirar el rol admin al último administrador de la organización.',
        )
      }
    }

    const now = new Date()

    await AppDataSource.transaction(async (manager) => {
      await manager.update(
        UserRoleAssignment,
        { userId: user.id, associationId, revokedAt: IsNull() },
        { revokedAt: now },
      )

      const assignments = candidateRoles.map((role) =>
        manager.create(UserRoleAssignment, {
          userId: user.id,
          associationId,
          roleId: role.id,
          grantedBy: context.actorUserId,
          grantedAt: now,
          revokedAt: null,
          expiresAt: null,
        }),
      )

      await manager.save(assignments)
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'auth.member_roles_updated',
      entitySchema: 'auth',
      entityTable: 'user_role_assignments',
      entityId: memberId,
      before: { roles: currentCodes },
      after: { roles: nextCodes },
      reason: input.reason ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return this.getMemberRoles(memberId, associationId)
  }

  private async resolveRoles(input: SetMemberRolesInput): Promise<Role[]> {
    const repository = AppDataSource.getRepository(Role)

    if (input.roleIds) {
      const uniqueIds = [...new Set(input.roleIds)]
      const roles = await repository.findBy({ id: In(uniqueIds) })

      if (roles.length !== uniqueIds.length) {
        throw new AppError(422, 'UNKNOWN_ROLE', 'Uno o más roles no existen.')
      }

      return roles.sort((left, right) => left.code.localeCompare(right.code))
    }

    if (input.roleCodes) {
      const uniqueCodes = [...new Set(input.roleCodes)]
      const roles = await repository.findBy({ code: In(uniqueCodes) })

      if (roles.length !== uniqueCodes.length) {
        throw new AppError(422, 'UNKNOWN_ROLE', 'Uno o más roles no existen.')
      }

      return roles.sort((left, right) => left.code.localeCompare(right.code))
    }

    throw new AppError(422, 'ROLE_REQUIRED', 'Debe indicar al menos un rol.')
  }
}

export const rolesService = new RolesService()
