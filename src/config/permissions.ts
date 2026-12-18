export const ROLE_CODES = [
  'admin',
  'president',
  'vice_president',
  'treasurer',
  'secretary',
  'credit_committee',
  'credit_officer',
  'auditor',
  'auditor_contador',
  'member',
] as const

export type RoleCode = (typeof ROLE_CODES)[number]

export const PERMISSIONS = [
  'members.manage',
  'members.read',
  'savings.read',
  'savings.collect',
  'loans.read',
  'loans.apply',
  'loans.policy',
  'loans.evaluate',
  'loans.recommend',
  'loans.request-documents',
  'loans.decide',
  'loans.committee_approve',
  'loans.window',
  'loans.presidency_approve',
  'loans.disburse',
  'loans.collect',
  'insurance.read',
  'insurance.collect',
  'treasury.read',
  'governance.read',
  'governance.manage',
  'meetings.create',
  'attendance.record',
  'fines.review',
  'fines.approve',
  'fines.collect',
  'fines.read',
  'credit.profit_distribute',
  'reports.view',
  'member.own',
  'meetings.respond',
] as const

export type Permission = (typeof PERMISSIONS)[number]

export const ROLE_PERMISSIONS: Record<RoleCode, Permission[]> = {
  admin: [
    'members.manage',
    'members.read',
    'savings.read',
    'savings.collect',
    'treasury.read',
    'governance.read',
    'reports.view',
    'loans.read',
    'loans.policy',
    'loans.committee_approve',
    'loans.window',
    'loans.presidency_approve',
    'credit.profit_distribute',
  ],
  president: [
    'governance.read',
    'governance.manage',
    'meetings.create',
    'fines.approve',
    'reports.view',
    'loans.read',
    'loans.decide',
    'loans.presidency_approve',
  ],
  vice_president: ['governance.read', 'governance.manage', 'meetings.create'],
  treasurer: [
    'savings.read',
    'savings.collect',
    'loans.read',
    'loans.collect',
    'loans.disburse',
    'insurance.read',
    'insurance.collect',
    'treasury.read',
    'fines.collect',
    'reports.view',
  ],
  secretary: ['governance.read', 'governance.manage', 'meetings.create', 'attendance.record', 'fines.review'],
  credit_committee: ['loans.read', 'loans.policy', 'loans.decide', 'loans.committee_approve'],
  credit_officer: [
    'loans.read',
    'loans.window',
    'loans.evaluate',
    'loans.recommend',
    'loans.request-documents',
  ],
  auditor: ['governance.read', 'treasury.read', 'reports.view'],
  auditor_contador: [
    'members.read',
    'savings.read',
    'loans.read',
    'insurance.read',
    'treasury.read',
    'governance.read',
    'fines.read',
    'reports.view',
  ],
  member: ['member.own', 'savings.read', 'loans.apply', 'insurance.read', 'meetings.respond'],
}

export function permissionsForRoles(roles: string[]): Permission[] {
  const permissions = new Set<Permission>()

  for (const role of roles) {
    const rolePermissions = ROLE_PERMISSIONS[role as RoleCode]
    if (rolePermissions) {
      for (const permission of rolePermissions) permissions.add(permission)
    }
  }

  return [...permissions]
}

export function isKnownRole(value: string): value is RoleCode {
  return ROLE_CODES.includes(value as RoleCode)
}
