import type { EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  Association,
  ContributionPlan,
  FinePolicy,
  SecurityPolicy,
  SystemConfiguration,
} from '../../entities'
import { AppError } from '../../utils/AppError'
import { auditService } from '../audit/audit.service'
import type { AuditContext } from '../audit/audit.context'
import type {
  OrganizationSettingsInput,
  OrganizationUpdateInput,
} from './organization.schema'

const DEFAULT_CONTRIBUTION = {
  amount: '25.00',
  dueDay: 1,
  graceDays: 5,
  refundable: true,
}

const DEFAULT_FINES = {
  enabled: false,
  amount: '0.00',
  mandatoryMeetingTypes: ['assembly'],
  justificationDays: 3,
  requiresApproval: true,
}

const DEFAULT_SECURITY = {
  jwtAccessTtlSeconds: 900,
  refreshAbsoluteDays: 30,
  refreshIdleDays: 7,
  maxFailedLoginAttempts: 5,
  lockoutMinutes: 15,
  requireStepUpForMoney: false,
  allowPasskeys: false,
}

export type PublicOrganization = {
  id: string
  code: string
  legalName: string
  displayName: string
  timezone: string
  currency: string
  status: string
  createdAt: string
}

export type PublicContributionSettings = {
  id: string
  code: string
  version: number
  amount: string
  dueDay: number
  graceDays: number
  effectiveFrom: string
  effectiveTo: string | null
  refundable: boolean
  status: string
  createdAt: string
}

export type PublicFineSettings = {
  id: string
  version: number
  enabled: boolean
  amount: string
  mandatoryMeetingTypes: string[]
  justificationDays: number
  requiresApproval: boolean
  effectiveFrom: string
  effectiveTo: string | null
}

export type PublicSecuritySettings = {
  jwtAccessTtlSeconds: number
  refreshAbsoluteDays: number
  refreshIdleDays: number
  maxFailedLoginAttempts: number
  lockoutMinutes: number
  requireStepUpForMoney: boolean
  allowPasskeys: boolean
  updatedAt: string
}

export type OrganizationSettings = {
  organization: PublicOrganization
  contribution: PublicContributionSettings | null
  fines: PublicFineSettings | null
  security: PublicSecuritySettings | null
  defaults: {
    contribution: typeof DEFAULT_CONTRIBUTION
    fines: typeof DEFAULT_FINES
    security: typeof DEFAULT_SECURITY
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

function toPublicOrganization(association: Association): PublicOrganization {
  return {
    id: association.id,
    code: association.code,
    legalName: association.legalName,
    displayName: association.displayName,
    timezone: association.timezone,
    currency: association.currency,
    status: association.status,
    createdAt: association.createdAt.toISOString(),
  }
}

function toPublicContribution(plan: ContributionPlan): PublicContributionSettings {
  return {
    id: plan.id,
    code: plan.code,
    version: plan.version,
    amount: plan.amount,
    dueDay: plan.dueDay,
    graceDays: plan.graceDays,
    effectiveFrom: plan.effectiveFrom,
    effectiveTo: plan.effectiveTo,
    refundable: plan.refundable,
    status: plan.status,
    createdAt: plan.createdAt.toISOString(),
  }
}

function toPublicFines(policy: FinePolicy): PublicFineSettings {
  return {
    id: policy.id,
    version: policy.version,
    enabled: policy.enabled,
    amount: policy.fineAmount,
    mandatoryMeetingTypes: Array.isArray(policy.mandatoryMeetingTypes)
      ? policy.mandatoryMeetingTypes.map((value) => String(value))
      : [],
    justificationDays: policy.justificationDays,
    requiresApproval: policy.requiresApproval,
    effectiveFrom: policy.effectiveFrom,
    effectiveTo: policy.effectiveTo,
  }
}

function toPublicSecurity(policy: SecurityPolicy): PublicSecuritySettings {
  return {
    jwtAccessTtlSeconds: policy.jwtAccessTtlSeconds,
    refreshAbsoluteDays: policy.refreshAbsoluteDays,
    refreshIdleDays: policy.refreshIdleDays,
    maxFailedLoginAttempts: policy.maxFailedLoginAttempts,
    lockoutMinutes: policy.lockoutMinutes,
    requireStepUpForMoney: policy.requireStepUpForMoney,
    allowPasskeys: policy.allowPasskeys,
    updatedAt: policy.updatedAt.toISOString(),
  }
}

class OrganizationService {
  async getCurrent(associationId: string): Promise<PublicOrganization> {
    const association = await this.requireAssociation(associationId)
    return toPublicOrganization(association)
  }

  async updateCurrent(
    associationId: string,
    input: OrganizationUpdateInput,
    context: AuditContext,
  ): Promise<PublicOrganization> {
    const before = await this.getCurrent(associationId)
    const repository = AppDataSource.getRepository(Association)
    const association = await repository.findOne({ where: { id: associationId } })

    if (!association) {
      throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'La organización no existe.')
    }

    if (input.legalName !== undefined) association.legalName = input.legalName
    if (input.displayName !== undefined) association.displayName = input.displayName
    if (input.timezone !== undefined) association.timezone = input.timezone
    if (input.currency !== undefined) association.currency = input.currency

    await repository.save(association)

    const after = toPublicOrganization(association)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'organization.updated',
      entitySchema: 'core',
      entityTable: 'associations',
      entityId: associationId,
      before: { ...before },
      after: { ...after },
      reason: input.reason ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async getSettings(associationId: string): Promise<OrganizationSettings> {
    const association = await this.requireAssociation(associationId)

    const [contribution, fines, security] = await Promise.all([
      this.findActiveContributionPlan(AppDataSource.manager, associationId),
      this.findActiveFinePolicy(AppDataSource.manager, associationId),
      AppDataSource.getRepository(SecurityPolicy).findOne({ where: { associationId } }),
    ])

    return {
      organization: toPublicOrganization(association),
      contribution: contribution ? toPublicContribution(contribution) : null,
      fines: fines ? toPublicFines(fines) : null,
      security: security ? toPublicSecurity(security) : null,
      defaults: {
        contribution: DEFAULT_CONTRIBUTION,
        fines: DEFAULT_FINES,
        security: DEFAULT_SECURITY,
      },
    }
  }

  async updateSettings(
    associationId: string,
    input: OrganizationSettingsInput,
    context: AuditContext,
  ): Promise<OrganizationSettings> {
    const before = await this.getSettings(associationId)

    await AppDataSource.transaction(async (manager) => {
      const association = await manager.findOne(Association, {
        where: { id: associationId },
      })

      if (!association) {
        throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'La organización no existe.')
      }

      let organizationChanged = false

      if (input.timezone !== undefined) {
        association.timezone = input.timezone
        organizationChanged = true
      }

      if (input.currency !== undefined) {
        association.currency = input.currency
        organizationChanged = true
      }

      if (organizationChanged) {
        await manager.save(association)
      }

      if (input.contribution) {
        await this.saveContributionSettings(manager, associationId, input.contribution)
      }

      if (input.fines) {
        await this.saveFineSettings(manager, associationId, input.fines, context.actorUserId)
      }

      if (input.security) {
        await this.saveSecuritySettings(manager, associationId, input.security, context.actorUserId)
      }
    })

    const after = await this.getSettings(associationId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'organization.settings_updated',
      entitySchema: 'core',
      entityTable: 'associations',
      entityId: associationId,
      before: {
        organization: before.organization,
        contribution: before.contribution,
        fines: before.fines,
        security: before.security,
      },
      after: {
        organization: after.organization,
        contribution: after.contribution,
        fines: after.fines,
        security: after.security,
      },
      reason: input.reason ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  private async requireAssociation(associationId: string): Promise<Association> {
    const association = await AppDataSource.getRepository(Association).findOne({
      where: { id: associationId },
    })

    if (!association) {
      throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'La organización no existe.')
    }

    return association
  }

  private findActiveContributionPlan(
    manager: EntityManager,
    associationId: string,
  ): Promise<ContributionPlan | null> {
    return manager
      .createQueryBuilder(ContributionPlan, 'plan')
      .where('plan.associationId = :associationId', { associationId })
      .andWhere("plan.status = 'active'")
      .andWhere('(plan.effective_to IS NULL OR plan.effective_to >= CURRENT_DATE)')
      .orderBy('plan.effectiveFrom', 'DESC')
      .addOrderBy('plan.version', 'DESC')
      .limit(1)
      .getOne()
  }

  private findActiveFinePolicy(
    manager: EntityManager,
    associationId: string,
  ): Promise<FinePolicy | null> {
    return manager
      .createQueryBuilder(FinePolicy, 'policy')
      .where('policy.associationId = :associationId', { associationId })
      .andWhere('(policy.effective_to IS NULL OR policy.effective_to >= CURRENT_DATE)')
      .orderBy('policy.effectiveFrom', 'DESC')
      .addOrderBy('policy.version', 'DESC')
      .limit(1)
      .getOne()
  }

  private async saveContributionSettings(
    manager: EntityManager,
    associationId: string,
    input: NonNullable<OrganizationSettingsInput['contribution']>,
  ): Promise<void> {
    let plan = await this.findActiveContributionPlan(manager, associationId)

    if (!plan) {
      plan = manager.create(ContributionPlan, {
        associationId,
        code: 'STANDARD',
        amount: input.amount ?? DEFAULT_CONTRIBUTION.amount,
        dueDay: input.dueDay ?? DEFAULT_CONTRIBUTION.dueDay,
        graceDays: input.graceDays ?? DEFAULT_CONTRIBUTION.graceDays,
        effectiveFrom: today(),
        effectiveTo: null,
        refundable: input.refundable ?? DEFAULT_CONTRIBUTION.refundable,
        status: 'active',
      })
    } else {
      if (input.amount !== undefined) plan.amount = input.amount
      if (input.dueDay !== undefined) plan.dueDay = input.dueDay
      if (input.graceDays !== undefined) plan.graceDays = input.graceDays
      if (input.refundable !== undefined) plan.refundable = input.refundable
    }

    await manager.save(plan)

    // Mantiene una sola cuota operativa: el formulario histórico de
    // configuración y la nueva tabla `core.configuration` no deben divergir.
    const configuration = await manager.findOne(SystemConfiguration, {
      where: { associationId },
    })

    if (configuration) {
      configuration.montoAportacionMensual = plan.amount
      await manager.save(configuration)
    } else {
      await manager.save(
        manager.create(SystemConfiguration, {
          associationId,
          montoAportacionMensual: plan.amount,
          permiteExcepcionMonto: true,
          mesCierreAnual: 12,
          tasaInteresCreditoMensual: '2.0000',
        }),
      )
    }
  }

  private async saveFineSettings(
    manager: EntityManager,
    associationId: string,
    input: NonNullable<OrganizationSettingsInput['fines']>,
    actorUserId: string | null,
  ): Promise<void> {
    let policy = await this.findActiveFinePolicy(manager, associationId)

    if (!policy) {
      policy = manager.create(FinePolicy, {
        associationId,
        enabled: input.enabled ?? DEFAULT_FINES.enabled,
        fineAmount: input.amount ?? DEFAULT_FINES.amount,
        mandatoryMeetingTypes:
          input.mandatoryMeetingTypes ?? DEFAULT_FINES.mandatoryMeetingTypes,
        justificationDays: input.justificationDays ?? DEFAULT_FINES.justificationDays,
        requiresApproval: input.requiresApproval ?? DEFAULT_FINES.requiresApproval,
        effectiveFrom: today(),
        effectiveTo: null,
        approvedBy: actorUserId,
      })
    } else {
      if (input.enabled !== undefined) policy.enabled = input.enabled
      if (input.amount !== undefined) policy.fineAmount = input.amount
      if (input.mandatoryMeetingTypes !== undefined) {
        policy.mandatoryMeetingTypes = input.mandatoryMeetingTypes
      }
      if (input.justificationDays !== undefined) {
        policy.justificationDays = input.justificationDays
      }
      if (input.requiresApproval !== undefined) {
        policy.requiresApproval = input.requiresApproval
      }
      if (actorUserId) policy.approvedBy = actorUserId
    }

    await manager.save(policy)
  }

  private async saveSecuritySettings(
    manager: EntityManager,
    associationId: string,
    input: NonNullable<OrganizationSettingsInput['security']>,
    actorUserId: string | null,
  ): Promise<void> {
    let policy = await manager.findOne(SecurityPolicy, { where: { associationId } })

    if (!policy) {
      policy = manager.create(SecurityPolicy, {
        associationId,
        ...DEFAULT_SECURITY,
        updatedBy: actorUserId,
      })
    }

    if (input.jwtAccessTtlSeconds !== undefined) {
      policy.jwtAccessTtlSeconds = input.jwtAccessTtlSeconds
    }
    if (input.refreshAbsoluteDays !== undefined) {
      policy.refreshAbsoluteDays = input.refreshAbsoluteDays
    }
    if (input.refreshIdleDays !== undefined) policy.refreshIdleDays = input.refreshIdleDays
    if (input.maxFailedLoginAttempts !== undefined) {
      policy.maxFailedLoginAttempts = input.maxFailedLoginAttempts
    }
    if (input.lockoutMinutes !== undefined) policy.lockoutMinutes = input.lockoutMinutes
    if (input.requireStepUpForMoney !== undefined) {
      policy.requireStepUpForMoney = input.requireStepUpForMoney
    }
    if (input.allowPasskeys !== undefined) policy.allowPasskeys = input.allowPasskeys
    if (actorUserId) policy.updatedBy = actorUserId

    await manager.save(policy)
  }
}

export const organizationService = new OrganizationService()
