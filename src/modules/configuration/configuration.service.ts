import type { EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  Association,
  ContributionPlan,
  SystemConfiguration,
} from '../../entities'
import {
  normalizeCreditAuthorities,
  type CommitteeMember,
  type CreditAuthorities,
} from '../../entities/core/SystemConfiguration'
import { AppError } from '../../utils/AppError'
import { auditService } from '../audit/audit.service'
import type { AuditContext } from '../audit/audit.context'
import type {
  CreateCommitteeMemberInput,
  UpdateCommitteeMemberInput,
  UpdateConfigurationInput,
} from './configuration.schema'

const DEFAULT_MONTHLY_AMOUNT = '25.00'
const DEFAULT_INITIAL_CONTRIBUTION_AMOUNT = '20.00'
const DEFAULT_EXCEPTION_ALLOWED = true
const DEFAULT_CLOSING_MONTH = 12
const DEFAULT_VOLUNTARY_MINIMUM = '0.00'
const DEFAULT_ADMIN_EXPENSE = '1.00'
const DEFAULT_ANNUAL_SAVINGS_LOCK_DAYS = 365
const DEFAULT_ATTENDANCE_FINE = '5.00'
const DEFAULT_CREDIT_INTEREST_RATE = '2.0000'
const DEFAULT_CREDIT_CITY = 'Vinces'
const DEFAULT_PLANILLA_LUZ_OBLIGATORIA = false
const DEFAULT_AUTHORIZATION_TEXT =
  'Autorizo a la Caja de Ahorro de la Asociación 15 de Septiembre a solicitar, verificar, conservar y tratar mi información personal y financiera para la gestión de mi membresía, ahorros, créditos y demás servicios institucionales.'
const DEFAULT_TERMS_TEXT =
  'He leído y acepto los términos y condiciones de la Caja de Ahorro.'

export type ConfigurationDto = {
  id: string
  associationId: string
  montoAportacionMensual: string
  montoAportacionInicial: string
  initialContributionAmount: string
  permiteExcepcionMonto: boolean
  mesCierreAnual: number
  montoMinimoFondoVoluntario: string
  montoGastoAdministrativo: string
  montoGastoAdministrativoAhorroMensual: string
  plazoMinimoRetiroAhorroDias: number
  montoMultaInasistenciaReunion: string
  periodoVigenciaTasasAnio: number
  tasaInteresCreditoMensual: string
  planillaLuzObligatoria: boolean
  textoAutorizacionCaja: string
  textoTerminosCondiciones: string
  comiteIntegrantes: CommitteeMember[]
  creditoGastosAdministrativos: string
  creditoDesgravamen: string
  creditoAutoridades: CreditAuthorities
  ciudadCredito: string
  createdAt: string
  updatedAt: string
}

const MAX_COMMITTEE_MEMBERS = 20

function normalizeCommitteeMembers(value: unknown): CommitteeMember[] {
  if (!Array.isArray(value)) return []
  const mapped = value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item, index) => ({
      nombre: typeof item.nombre === 'string' ? item.nombre.trim() : '',
      cedula: typeof item.cedula === 'string' ? item.cedula.trim() : '',
      cargo: typeof item.cargo === 'string' ? item.cargo.trim() : '',
      activo: typeof item.activo === 'boolean' ? item.activo : true,
      orden:
        typeof item.orden === 'number' && Number.isFinite(item.orden)
          ? Math.max(0, Math.trunc(item.orden))
          : index,
    }))
    .filter((item) => Boolean(item.nombre || item.cedula || item.cargo))
    .sort((left, right) => left.orden - right.orden)
    .slice(0, MAX_COMMITTEE_MEMBERS)
  return mapped.map((item, index) => ({ ...item, orden: index }))
}

type CommitteeRoleKey = 'presidenta' | 'secretaria' | 'vocal'

function committeeRoleForCargo(cargo: string): CommitteeRoleKey | null {
  const normalized = cargo
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
  if (normalized.includes('president')) return 'presidenta'
  if (normalized.includes('secretar')) return 'secretaria'
  if (normalized.includes('vocal')) return 'vocal'
  return null
}

/**
 * Mantiene sincronizadas las autoridades que firman Resolución/Acta con los
 * integrantes activos del Comité (mismo origen de datos que la votación).
 */
function syncAuthoritiesWithCommitteeMembers(
  current: CreditAuthorities,
  nextMembers: CommitteeMember[],
  previousMembers: CommitteeMember[],
): CreditAuthorities {
  const next: CreditAuthorities = { ...current }
  const activeMembers = nextMembers.filter((member) => member.activo !== false)
  const roles: CommitteeRoleKey[] = ['presidenta', 'secretaria', 'vocal']

  for (const role of roles) {
    const match = activeMembers.find((member) => committeeRoleForCargo(member.cargo) === role)
    const nameKey = `${role}Nombre` as const
    const cedulaKey = `${role}Cedula` as const
    if (match) {
      next[nameKey] = match.nombre
      next[cedulaKey] = match.cedula
      continue
    }
    const previousMatch = previousMembers.find(
      (member) => committeeRoleForCargo(member.cargo) === role,
    )
    if (previousMatch && next[nameKey].trim() === previousMatch.nombre.trim()) {
      next[nameKey] = ''
      next[cedulaKey] = ''
    }
  }

  return next
}

function toDto(row: SystemConfiguration): ConfigurationDto {
  const initialContributionAmount = Number(
    row.montoAportacionInicial ?? DEFAULT_INITIAL_CONTRIBUTION_AMOUNT,
  ).toFixed(2)

  return {
    id: row.id,
    associationId: row.associationId,
    montoAportacionMensual: Number(row.montoAportacionMensual).toFixed(2),
    montoAportacionInicial: initialContributionAmount,
    initialContributionAmount,
    permiteExcepcionMonto: row.permiteExcepcionMonto,
    mesCierreAnual: Number(row.mesCierreAnual),
    montoMinimoFondoVoluntario: Number(
      row.montoMinimoFondoVoluntario ?? DEFAULT_VOLUNTARY_MINIMUM,
    ).toFixed(2),
    montoGastoAdministrativo: Number(
      row.montoGastoAdministrativo ?? DEFAULT_ADMIN_EXPENSE,
    ).toFixed(2),
    montoGastoAdministrativoAhorroMensual: Number(
      row.montoGastoAdministrativoAhorroMensual ?? DEFAULT_ADMIN_EXPENSE,
    ).toFixed(2),
    plazoMinimoRetiroAhorroDias: Number(
      row.plazoMinimoRetiroAhorroDias ?? DEFAULT_ANNUAL_SAVINGS_LOCK_DAYS,
    ),
    montoMultaInasistenciaReunion: Number(
      row.montoMultaInasistenciaReunion ?? DEFAULT_ATTENDANCE_FINE,
    ).toFixed(2),
    periodoVigenciaTasasAnio: Number(
      row.periodoVigenciaTasasAnio ?? new Date().getUTCFullYear(),
    ),
    tasaInteresCreditoMensual: Number(
      row.tasaInteresCreditoMensual ?? DEFAULT_CREDIT_INTEREST_RATE,
    ).toFixed(4),
    planillaLuzObligatoria:
      row.planillaLuzObligatoria ?? DEFAULT_PLANILLA_LUZ_OBLIGATORIA,
    textoAutorizacionCaja:
      row.textoAutorizacionCaja?.trim() || DEFAULT_AUTHORIZATION_TEXT,
    textoTerminosCondiciones:
      row.textoTerminosCondiciones?.trim() || DEFAULT_TERMS_TEXT,
    comiteIntegrantes: normalizeCommitteeMembers(row.comiteIntegrantes),
    creditoGastosAdministrativos: Number(
      row.creditoGastosAdministrativos ?? '0',
    ).toFixed(2),
    creditoDesgravamen: Number(row.creditoDesgravamen ?? '0').toFixed(2),
    creditoAutoridades: normalizeCreditAuthorities(row.creditoAutoridades),
    ciudadCredito: row.ciudadCredito?.trim() || DEFAULT_CREDIT_CITY,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

function today(): string {
  return new Date().toISOString().slice(0, 10)
}

class ConfigurationService {
  /**
   * Obtiene o crea la configuración de la asociación. Es seguro llamarlo
   * dentro de una transacción de negocio (aportaciones, retiros, reuniones).
   */
  async getOrCreate(
    manager: EntityManager,
    associationId: string,
  ): Promise<SystemConfiguration> {
    const existing = await manager.findOne(SystemConfiguration, {
      where: { associationId },
    })

    if (existing) return existing

    const planRows = await manager.query<Array<{ amount: string }>>(
      `SELECT amount::text AS amount
         FROM savings.contribution_plans
        WHERE association_id = $1 AND status = 'active'
        ORDER BY effective_from DESC, version DESC
        LIMIT 1`,
      [associationId],
    )

    const row = manager.create(SystemConfiguration, {
      associationId,
      montoAportacionMensual: planRows[0]?.amount ?? DEFAULT_MONTHLY_AMOUNT,
      montoAportacionInicial: DEFAULT_INITIAL_CONTRIBUTION_AMOUNT,
      permiteExcepcionMonto: DEFAULT_EXCEPTION_ALLOWED,
      mesCierreAnual: DEFAULT_CLOSING_MONTH,
      montoMinimoFondoVoluntario: DEFAULT_VOLUNTARY_MINIMUM,
      montoGastoAdministrativo: DEFAULT_ADMIN_EXPENSE,
      montoGastoAdministrativoAhorroMensual: DEFAULT_ADMIN_EXPENSE,
      plazoMinimoRetiroAhorroDias: DEFAULT_ANNUAL_SAVINGS_LOCK_DAYS,
      montoMultaInasistenciaReunion: DEFAULT_ATTENDANCE_FINE,
      periodoVigenciaTasasAnio: new Date().getUTCFullYear(),
      tasaInteresCreditoMensual: DEFAULT_CREDIT_INTEREST_RATE,
      planillaLuzObligatoria: DEFAULT_PLANILLA_LUZ_OBLIGATORIA,
      textoAutorizacionCaja: DEFAULT_AUTHORIZATION_TEXT,
      textoTerminosCondiciones: DEFAULT_TERMS_TEXT,
      comiteIntegrantes: [],
      creditoGastosAdministrativos: '0.00',
      creditoDesgravamen: '0.00',
      creditoAutoridades: normalizeCreditAuthorities(null),
      ciudadCredito: DEFAULT_CREDIT_CITY,
    })

    try {
      return await manager.save(row)
    } catch (error) {
      // Otra transacción pudo crear la fila entre la lectura y la escritura.
      const concurrent = await manager.findOne(SystemConfiguration, {
        where: { associationId },
      })

      if (concurrent) return concurrent
      throw error
    }
  }

  async get(associationId: string): Promise<ConfigurationDto> {
    const row = await this.getOrCreate(AppDataSource.manager, associationId)
    return toDto(row)
  }

  async update(
    associationId: string,
    input: UpdateConfigurationInput,
    context: AuditContext,
  ): Promise<ConfigurationDto> {
    const result = await AppDataSource.transaction(async (manager) => {
      const association = await manager.findOne(Association, {
        where: { id: associationId },
      })

      if (!association) {
        throw new AppError(404, 'ORGANIZATION_NOT_FOUND', 'La organización no existe.')
      }

      const current = await this.getOrCreate(manager, associationId)
      const before = toDto(current)

      if (input.montoAportacionMensual !== undefined) {
        current.montoAportacionMensual = input.montoAportacionMensual
      }
      const initialContributionAmount =
        input.initialContributionAmount ?? input.montoAportacionInicial
      if (initialContributionAmount !== undefined) {
        current.montoAportacionInicial = initialContributionAmount
      }
      if (input.permiteExcepcionMonto !== undefined) {
        current.permiteExcepcionMonto = input.permiteExcepcionMonto
      }
      if (input.mesCierreAnual !== undefined) {
        current.mesCierreAnual = input.mesCierreAnual
      }
      if (input.montoMinimoFondoVoluntario !== undefined) {
        current.montoMinimoFondoVoluntario = input.montoMinimoFondoVoluntario
      }
      if (input.montoGastoAdministrativo !== undefined) {
        current.montoGastoAdministrativo = input.montoGastoAdministrativo
      }
      if (input.montoGastoAdministrativoAhorroMensual !== undefined) {
        current.montoGastoAdministrativoAhorroMensual =
          input.montoGastoAdministrativoAhorroMensual
      }
      if (input.plazoMinimoRetiroAhorroDias !== undefined) {
        current.plazoMinimoRetiroAhorroDias = input.plazoMinimoRetiroAhorroDias
      }
      if (input.montoMultaInasistenciaReunion !== undefined) {
        current.montoMultaInasistenciaReunion = input.montoMultaInasistenciaReunion
      }
      if (input.periodoVigenciaTasasAnio !== undefined) {
        current.periodoVigenciaTasasAnio = input.periodoVigenciaTasasAnio
      }
      if (input.tasaInteresCreditoMensual !== undefined) {
        current.tasaInteresCreditoMensual = input.tasaInteresCreditoMensual
      }
      if (input.planillaLuzObligatoria !== undefined) {
        current.planillaLuzObligatoria = input.planillaLuzObligatoria
      }
      if (input.textoAutorizacionCaja !== undefined) {
        current.textoAutorizacionCaja = input.textoAutorizacionCaja
      }
      if (input.textoTerminosCondiciones !== undefined) {
        current.textoTerminosCondiciones = input.textoTerminosCondiciones
      }
      if (input.comiteIntegrantes !== undefined) {
        const previousMembers = normalizeCommitteeMembers(current.comiteIntegrantes)
        const nextMembers = normalizeCommitteeMembers(input.comiteIntegrantes)
        current.comiteIntegrantes = nextMembers
        current.creditoAutoridades = syncAuthoritiesWithCommitteeMembers(
          normalizeCreditAuthorities(current.creditoAutoridades),
          nextMembers,
          previousMembers,
        )
      }
      if (input.creditoGastosAdministrativos !== undefined) {
        current.creditoGastosAdministrativos = input.creditoGastosAdministrativos
      }
      if (input.creditoDesgravamen !== undefined) {
        current.creditoDesgravamen = input.creditoDesgravamen
      }
      if (input.creditoAutoridades !== undefined) {
        current.creditoAutoridades = normalizeCreditAuthorities(input.creditoAutoridades)
      }
      if (input.ciudadCredito !== undefined) {
        current.ciudadCredito = input.ciudadCredito
      }

      await manager.save(current)

      // La cuota configurada es la fuente de verdad del plan activo. Así las
      // obligaciones futuras se generan con el mismo monto que la UI precarga.
      if (input.montoAportacionMensual !== undefined) {
        const plan = await manager
          .createQueryBuilder(ContributionPlan, 'plan')
          .where('plan.association_id = :associationId', { associationId })
          .andWhere("plan.status = 'active'")
          .andWhere('(plan.effective_to IS NULL OR plan.effective_to >= CURRENT_DATE)')
          .orderBy('plan.effective_from', 'DESC')
          .addOrderBy('plan.version', 'DESC')
          .getOne()

        if (plan) {
          plan.amount = input.montoAportacionMensual
          await manager.save(plan)
        } else {
          await manager.save(
            manager.create(ContributionPlan, {
              associationId,
              code: 'STANDARD',
              amount: input.montoAportacionMensual,
              dueDay: 1,
              graceDays: 5,
              effectiveFrom: today(),
              effectiveTo: null,
              refundable: true,
              status: 'active',
            }),
          )
        }
      }

      return { before, after: toDto(current) }
    })

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'configuration.updated',
      entitySchema: 'core',
      entityTable: 'configuration',
      entityId: result.after.id,
      before: result.before,
      after: result.after,
      reason: input.reason ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return result.after
  }

  async createCommitteeMember(
    associationId: string,
    input: CreateCommitteeMemberInput,
    context: AuditContext,
  ): Promise<ConfigurationDto> {
    const current = await this.get(associationId)
    const nextOrder =
      current.comiteIntegrantes.reduce(
        (max, member) => Math.max(max, member.orden ?? 0),
        -1,
      ) + 1
    const nextMembers: CommitteeMember[] = [
      ...current.comiteIntegrantes,
      {
        nombre: input.nombre.trim(),
        cedula: input.cedula.trim(),
        cargo: input.cargo.trim(),
        activo: input.activo,
        orden: input.orden ?? nextOrder,
      },
    ]
    return this.update(
      associationId,
      {
        comiteIntegrantes: nextMembers,
        reason: input.reason ?? 'Alta de integrante del Comité de Crédito',
      },
      context,
    )
  }

  async updateCommitteeMember(
    associationId: string,
    index: number,
    input: UpdateCommitteeMemberInput,
    context: AuditContext,
  ): Promise<ConfigurationDto> {
    const current = await this.get(associationId)
    const existing = current.comiteIntegrantes[index]
    if (!existing) {
      throw new AppError(
        404,
        'COMMITTEE_MEMBER_NOT_FOUND',
        'El integrante del Comité de Crédito no existe.',
      )
    }
    const nextMembers = current.comiteIntegrantes.map((member, memberIndex) =>
      memberIndex === index
        ? {
            ...member,
            nombre: input.nombre !== undefined ? input.nombre.trim() : member.nombre,
            cedula: input.cedula !== undefined ? input.cedula.trim() : member.cedula,
            cargo: input.cargo !== undefined ? input.cargo.trim() : member.cargo,
            activo: input.activo !== undefined ? input.activo : (member.activo ?? true),
            orden: input.orden !== undefined ? input.orden : (member.orden ?? memberIndex),
          }
        : member,
    )
    return this.update(
      associationId,
      {
        comiteIntegrantes: nextMembers,
        reason: input.reason ?? 'Actualización de integrante del Comité de Crédito',
      },
      context,
    )
  }

  async deleteCommitteeMember(
    associationId: string,
    index: number,
    context: AuditContext,
    reason?: string,
  ): Promise<ConfigurationDto> {
    const current = await this.get(associationId)
    if (!current.comiteIntegrantes[index]) {
      throw new AppError(
        404,
        'COMMITTEE_MEMBER_NOT_FOUND',
        'El integrante del Comité de Crédito no existe.',
      )
    }
    const nextMembers = current.comiteIntegrantes.filter((_, memberIndex) => memberIndex !== index)
    return this.update(
      associationId,
      {
        comiteIntegrantes: nextMembers,
        reason: reason ?? 'Eliminación de integrante del Comité de Crédito',
      },
      context,
    )
  }
}

export const configurationService = new ConfigurationService()
