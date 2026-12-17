import { In, type EntityManager } from 'typeorm'
import { AppDataSource } from '../../config/database'
import {
  Beneficiary,
  BenefitClaim,
  ClaimDocument,
  ClaimPayout,
  ClaimStatusEvent,
  Disbursement,
  Fund,
  Member,
  MemberCoverage,
  Person,
  PremiumObligation,
  Program,
  ProgramVersion,
} from '../../entities'
import {
  FinanceJournalStatus,
  InsuranceClaimStatus,
  InsuranceCoverageStatus,
} from '../../entities/enums'
import { AppError } from '../../utils/AppError'
import { encryptPii, hmacHex } from '../../utils/crypto'
import type { AuditContext } from '../audit/audit.context'
import { auditService } from '../audit/audit.service'
import {
  centsToMoney,
  moneyToCents,
  todayIso,
} from '../finance/finance.constants'
import {
  assertPeriodOpen,
  beginIdempotency,
  cashBalance,
  completeIdempotency,
  createJournalEntry,
  getFundAccounts,
  getFundForUpdate,
  lockAssociation,
  nextEntryNumber,
} from '../finance/ledger.service'
import type {
  ApproveClaimInput,
  CreateBeneficiaryInput,
  CreateClaimInput,
  CreateCoverageInput,
  CreatePolicyInput,
  DeliverClaimInput,
  EvaluateClaimInput,
  ListBeneficiariesQuery,
  ListClaimsQuery,
  ListPoliciesQuery,
  PolicyStatusInput,
  RejectClaimInput,
  UpdateBeneficiaryInput,
  UpdateCoverageInput,
} from './insurance.schema'

const CLAIM_OPEN_STATUSES = new Set<InsuranceClaimStatus>([
  InsuranceClaimStatus.SUBMITTED,
  InsuranceClaimStatus.VERIFYING,
  InsuranceClaimStatus.EVALUATING,
])

const POLICY_TRANSITIONS: Record<InsuranceCoverageStatus, InsuranceCoverageStatus[]> = {
  [InsuranceCoverageStatus.PENDING]: [
    InsuranceCoverageStatus.ACTIVE,
    InsuranceCoverageStatus.CANCELLED,
  ],
  [InsuranceCoverageStatus.ACTIVE]: [
    InsuranceCoverageStatus.EXPIRED,
    InsuranceCoverageStatus.LAPSED,
    InsuranceCoverageStatus.CANCELLED,
  ],
  [InsuranceCoverageStatus.EXPIRED]: [],
  [InsuranceCoverageStatus.LAPSED]: [],
  [InsuranceCoverageStatus.CANCELLED]: [],
}

type ProgramVersionDto = {
  id: string
  version: number
  effectiveFrom: string
  effectiveTo: string | null
  premiumMode: string
  paymentTrigger: string
  premiumAmountType: string
  premiumAmount: string
  percentageBase: string | null
  fixedDeathBenefit: string | null
  coverageDurationMonths: number | null
  debtReliefEnabled: boolean
  conditions: unknown
  approvedBy: string | null
  createdAt: string | null
  coverageLimit: string
}

type ProgramDto = {
  id: string
  associationId: string
  fundId: string
  fundCode: string | null
  code: string
  name: string
  coverageKind: string
  administratorType: string
  insurerName: string | null
  active: boolean
  createdAt: string | null
  currentVersion: ProgramVersionDto | null
  versions?: ProgramVersionDto[]
}

type PolicyDto = {
  id: string
  memberId: string
  memberCode: string
  memberName: string
  programVersionId: string
  coverageCode: string
  startsOn: string | null
  endsOn: string | null
  status: InsuranceCoverageStatus
  createdAt: string | null
  approvedAt: string | null
  program: {
    id: string
    code: string
    name: string
    coverageKind: string
    administratorType: string
    insurerName: string | null
    active: boolean
  }
  version: ProgramVersionDto
  coverageLimit: string
  usedCoverage: string
  availableCoverage: string
  vigente: boolean
}

type BeneficiaryDto = {
  id: string
  memberId: string
  personId: string
  name: string
  givenNames: string
  familyNames: string
  relationship: string | null
  allocationPercent: string | null
  validFrom: string
  validTo: string | null
  approvedBy: string | null
  reviewStatus: 'approved' | 'pending'
  identityType: string | null
  identityLast4: string | null
  identityProtected: boolean
  birthDate: string | null
  createdAt: string | null
}

type ClaimDto = {
  id: string
  claimNumber: string
  memberId: string
  memberCode: string
  memberName: string
  coverageId: string
  coverageCode: string
  claimType: string
  occurredOn: string
  reportedOn: string
  requestedAmount: string | null
  approvedAmount: string | null
  status: InsuranceClaimStatus
  reason: string | null
  createdBy: string
  decidedBy: string | null
  decidedAt: string | null
  createdAt: string | null
  program: { id: string; code: string; name: string; coverageKind: string }
  coverageLimit: string
  usedCoverage: string
  availableCoverage: string
  policyVigente: boolean
  statusEvents?: Array<{
    id: string
    fromStatus: InsuranceClaimStatus | null
    toStatus: InsuranceClaimStatus
    actorUserId: string
    reason: string | null
    occurredAt: string
  }>
  documents?: Array<{
    id: string
    fileId: string
    documentType: string
    reviewStatus: string
    reviewedBy: string | null
  }>
  payouts?: Array<{
    id: string
    beneficiaryId: string | null
    relatedLoanId: string | null
    disbursementId: string | null
    amount: string
    status: string
    createdAt: string | null
  }>
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null
  return value instanceof Date ? value.toISOString() : value
}

function dateOnly(value: string): string {
  return value.slice(0, 10)
}

function dayBefore(value: string): string {
  const date = new Date(`${value}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

function addMonths(value: string, months: number): string {
  const date = new Date(`${value}T00:00:00.000Z`)
  date.setUTCMonth(date.getUTCMonth() + months)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

function personNamesFromInput(input: {
  name?: string
  givenNames?: string
  familyNames?: string
}): { givenNames: string; familyNames: string } {
  if (input.givenNames && input.familyNames) {
    return { givenNames: input.givenNames, familyNames: input.familyNames }
  }

  const parts = (input.name ?? '').trim().split(/\s+/).filter(Boolean)

  if (parts.length === 0) {
    throw new AppError(422, 'BENEFICIARY_NAME_REQUIRED', 'El nombre del beneficiario es obligatorio.')
  }

  if (parts.length === 1) {
    const only = parts[0] as string
    return { givenNames: only, familyNames: only }
  }

  return {
    givenNames: parts.slice(0, -1).join(' '),
    familyNames: parts[parts.length - 1] as string,
  }
}

function coverageLimitCents(version: ProgramVersion): number {
  const fixed = moneyToCents(version.fixedDeathBenefit)
  if (fixed > 0) return fixed

  const conditions = (version.conditions ?? {}) as Record<string, unknown>
  const candidates = [
    'coverageAmount',
    'maxCoverageAmount',
    'sumInsured',
    'benefitAmount',
    'deathBenefit',
  ]

  for (const key of candidates) {
    const cents = moneyToCents(conditions[key] as string | number | null | undefined)
    if (cents > 0) return cents
  }

  return 0
}

function versionDto(version: ProgramVersion): ProgramVersionDto {
  return {
    id: version.id,
    version: version.version,
    effectiveFrom: dateOnly(version.effectiveFrom),
    effectiveTo: version.effectiveTo ? dateOnly(version.effectiveTo) : null,
    premiumMode: version.premiumMode,
    paymentTrigger: version.paymentTrigger,
    premiumAmountType: version.premiumAmountType,
    premiumAmount: version.premiumAmount,
    percentageBase: version.percentageBase,
    fixedDeathBenefit: version.fixedDeathBenefit,
    coverageDurationMonths: version.coverageDurationMonths,
    debtReliefEnabled: version.debtReliefEnabled,
    conditions: version.conditions,
    approvedBy: version.approvedBy,
    createdAt: isoOrNull(version.createdAt),
    coverageLimit: centsToMoney(coverageLimitCents(version)),
  }
}

function currentVersion(
  versions: ProgramVersion[],
  onDate = todayIso(),
): ProgramVersion | null {
  const effective = versions
    .filter(
      (version) =>
        dateOnly(version.effectiveFrom) <= onDate &&
        (!version.effectiveTo || dateOnly(version.effectiveTo) >= onDate),
    )
    .sort((a, b) => b.version - a.version)

  return effective[0] ?? null
}

function policyVigente(policy: MemberCoverage, onDate = todayIso()): boolean {
  if (policy.status !== InsuranceCoverageStatus.ACTIVE) return false
  const start = policy.startsOn ? dateOnly(policy.startsOn) : null
  const end = policy.endsOn ? dateOnly(policy.endsOn) : null

  return (!start || start <= onDate) && (!end || end >= onDate)
}

function policyDto(
  policy: MemberCoverage,
  usedCents: number,
  onDate = todayIso(),
): PolicyDto {
  const limitCents = coverageLimitCents(policy.programVersion)
  const available = Math.max(limitCents - usedCents, 0)

  return {
    id: policy.id,
    memberId: policy.memberId,
    memberCode: policy.member.memberCode,
    memberName: `${policy.member.person.givenNames} ${policy.member.person.familyNames}`.trim(),
    programVersionId: policy.programVersionId,
    coverageCode: policy.coverageCode,
    startsOn: policy.startsOn ? dateOnly(policy.startsOn) : null,
    endsOn: policy.endsOn ? dateOnly(policy.endsOn) : null,
    status: policy.status,
    createdAt: isoOrNull(policy.createdAt),
    approvedAt: isoOrNull(policy.approvedAt),
    program: {
      id: policy.programVersion.program.id,
      code: policy.programVersion.program.code,
      name: policy.programVersion.program.name,
      coverageKind: policy.programVersion.program.coverageKind,
      administratorType: policy.programVersion.program.administratorType,
      insurerName: policy.programVersion.program.insurerName,
      active: policy.programVersion.program.active,
    },
    version: versionDto(policy.programVersion),
    coverageLimit: centsToMoney(limitCents),
    usedCoverage: centsToMoney(usedCents),
    availableCoverage: centsToMoney(available),
    vigente: policyVigente(policy, onDate),
  }
}

function beneficiaryDto(beneficiary: Beneficiary): BeneficiaryDto {
  const person = beneficiary.person

  return {
    id: beneficiary.id,
    memberId: beneficiary.memberId,
    personId: beneficiary.personId,
    name: `${person.givenNames} ${person.familyNames}`.trim(),
    givenNames: person.givenNames,
    familyNames: person.familyNames,
    relationship: beneficiary.relationship,
    allocationPercent: beneficiary.allocationPercent,
    validFrom: dateOnly(beneficiary.validFrom),
    validTo: beneficiary.validTo ? dateOnly(beneficiary.validTo) : null,
    approvedBy: beneficiary.approvedBy,
    reviewStatus: beneficiary.approvedBy ? 'approved' : 'pending',
    identityType: person.identityType,
    identityLast4: person.identityLast4,
    identityProtected: Boolean(person.identityCiphertext || person.identityLast4),
    birthDate: person.birthDate ? dateOnly(person.birthDate) : null,
    createdAt: isoOrNull(beneficiary.createdAt),
  }
}

function claimDto(
  claim: BenefitClaim,
  usedCents: number,
  options: {
    statusEvents?: ClaimStatusEvent[]
    documents?: ClaimDocument[]
    payouts?: ClaimPayout[]
  } = {},
): ClaimDto {
  const limitCents = coverageLimitCents(claim.coverage.programVersion)
  const available = Math.max(limitCents - usedCents, 0)

  return {
    id: claim.id,
    claimNumber: claim.claimNumber,
    memberId: claim.memberId,
    memberCode: claim.member.memberCode,
    memberName: `${claim.member.person.givenNames} ${claim.member.person.familyNames}`.trim(),
    coverageId: claim.coverageId,
    coverageCode: claim.coverage.coverageCode,
    claimType: claim.claimType,
    occurredOn: dateOnly(claim.occurredOn),
    reportedOn: dateOnly(claim.reportedOn),
    requestedAmount: claim.requestedAmount,
    approvedAmount: claim.approvedAmount,
    status: claim.status,
    reason: claim.reason,
    createdBy: claim.createdBy,
    decidedBy: claim.decidedBy,
    decidedAt: isoOrNull(claim.decidedAt),
    createdAt: isoOrNull(claim.createdAt),
    program: {
      id: claim.coverage.programVersion.program.id,
      code: claim.coverage.programVersion.program.code,
      name: claim.coverage.programVersion.program.name,
      coverageKind: claim.coverage.programVersion.program.coverageKind,
    },
    coverageLimit: centsToMoney(limitCents),
    usedCoverage: centsToMoney(usedCents),
    availableCoverage: centsToMoney(available),
    policyVigente: policyVigente(claim.coverage),
    ...(options.statusEvents
      ? {
          statusEvents: options.statusEvents.map((event) => ({
            id: event.id,
            fromStatus: event.fromStatus,
            toStatus: event.toStatus,
            actorUserId: event.actorUserId,
            reason: event.reason,
            occurredAt: isoOrNull(event.occurredAt) ?? '',
          })),
        }
      : {}),
    ...(options.documents
      ? {
          documents: options.documents.map((document) => ({
            id: document.id,
            fileId: document.fileId,
            documentType: document.documentType,
            reviewStatus: document.reviewStatus,
            reviewedBy: document.reviewedBy,
          })),
        }
      : {}),
    ...(options.payouts
      ? {
          payouts: options.payouts.map((payout) => ({
            id: payout.id,
            beneficiaryId: payout.beneficiaryId,
            relatedLoanId: payout.relatedLoanId,
            disbursementId: payout.disbursementId,
            amount: payout.amount,
            status: payout.status,
            createdAt: isoOrNull(payout.createdAt),
          })),
        }
      : {}),
  }
}

async function usedClaimAmounts(
  manager: EntityManager,
  coverageIds: string[],
): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  if (coverageIds.length === 0) return map

  const rows = await manager.query<Array<{ coverage_id: string; amount: string }>>(
    `SELECT coverage_id, COALESCE(SUM(approved_amount), 0)::text AS amount
       FROM insurance.benefit_claims
      WHERE coverage_id = ANY($1::uuid[])
        AND status IN ('approved', 'paid')
      GROUP BY coverage_id`,
    [coverageIds],
  )

  for (const row of rows) {
    map.set(row.coverage_id, moneyToCents(row.amount))
  }

  return map
}

async function usedClaimAmountForCoverage(
  manager: EntityManager,
  coverageId: string,
  excludeClaimId?: string,
): Promise<number> {
  const rows = await manager.query<Array<{ amount: string }>>(
    `SELECT COALESCE(SUM(approved_amount), 0)::text AS amount
       FROM insurance.benefit_claims
      WHERE coverage_id = $1
        AND status IN ('approved', 'paid')
        ${excludeClaimId ? 'AND id <> $2' : ''}`,
    excludeClaimId ? [coverageId, excludeClaimId] : [coverageId],
  )

  return moneyToCents(rows[0]?.amount ?? '0')
}

async function claimDetail(
  manager: EntityManager,
  associationId: string,
  claimId: string,
): Promise<ClaimDto> {
  const claim = await manager
    .createQueryBuilder(BenefitClaim, 'claim')
    .innerJoinAndSelect('claim.member', 'member')
    .innerJoinAndSelect('member.person', 'person')
    .innerJoinAndSelect('claim.coverage', 'coverage')
    .innerJoinAndSelect('coverage.programVersion', 'version')
    .innerJoinAndSelect('version.program', 'program')
    .where('claim.id = :claimId', { claimId })
    .andWhere('program.associationId = :associationId', { associationId })
    .getOne()

  if (!claim) {
    throw new AppError(404, 'CLAIM_NOT_FOUND', 'El reclamo no existe en esta organización.')
  }

  const statusEvents = await manager.find(ClaimStatusEvent, {
    where: { claimId },
    order: { occurredAt: 'ASC' },
  })
  const documents = await manager.find(ClaimDocument, { where: { claimId } })
  const payouts = await manager.find(ClaimPayout, {
    where: { claimId },
    order: { createdAt: 'ASC' },
  })
  const usedCents = await usedClaimAmountForCoverage(manager, claim.coverageId)

  return claimDto(claim, usedCents, { statusEvents, documents, payouts })
}

class InsuranceService {
  // ------------------------------ Coberturas -----------------------------

  async listCoverages(
    associationId: string,
    options: { active?: boolean; includeVersions?: boolean; onDate?: string } = {},
  ): Promise<ProgramDto[]> {
    const programs = await AppDataSource.getRepository(Program).find({
      where: {
        associationId,
        ...(options.active === undefined ? {} : { active: options.active }),
      },
      relations: { fund: true },
      order: { createdAt: 'DESC' },
    })

    if (programs.length === 0) return []

    const versions = await AppDataSource.getRepository(ProgramVersion).find({
      where: { programId: In(programs.map((program) => program.id)) },
      order: { version: 'DESC' },
    })

    const byProgram = new Map<string, ProgramVersion[]>()
    for (const version of versions) {
      const list = byProgram.get(version.programId) ?? []
      list.push(version)
      byProgram.set(version.programId, list)
    }

    return programs.map((program) => {
      const programVersions = byProgram.get(program.id) ?? []
      const activeVersion = currentVersion(programVersions, options.onDate ?? todayIso())

      return {
        id: program.id,
        associationId: program.associationId,
        fundId: program.fundId,
        fundCode: program.fund?.code ?? null,
        code: program.code,
        name: program.name,
        coverageKind: program.coverageKind,
        administratorType: program.administratorType,
        insurerName: program.insurerName,
        active: program.active,
        createdAt: isoOrNull(program.createdAt),
        currentVersion: activeVersion ? versionDto(activeVersion) : null,
        ...(options.includeVersions
          ? { versions: programVersions.map(versionDto) }
          : {}),
      }
    })
  }

  async getCoverage(associationId: string, programId: string): Promise<ProgramDto> {
    const program = await AppDataSource.getRepository(Program).findOne({
      where: { id: programId, associationId },
      relations: { fund: true },
    })

    if (!program) {
      throw new AppError(404, 'COVERAGE_NOT_FOUND', 'El plan de seguro no existe.')
    }

    const versions = await AppDataSource.getRepository(ProgramVersion).find({
      where: { programId },
      order: { version: 'DESC' },
    })
    const activeVersion = currentVersion(versions)

    return {
      id: program.id,
      associationId: program.associationId,
      fundId: program.fundId,
      fundCode: program.fund?.code ?? null,
      code: program.code,
      name: program.name,
      coverageKind: program.coverageKind,
      administratorType: program.administratorType,
      insurerName: program.insurerName,
      active: program.active,
      createdAt: isoOrNull(program.createdAt),
      currentVersion: activeVersion ? versionDto(activeVersion) : null,
      versions: versions.map(versionDto),
    }
  }

  async getActivePolicy(associationId: string) {
    const coverages = await this.listCoverages(associationId, {
      active: true,
      includeVersions: true,
    })
    const active = coverages.find((coverage) => coverage.currentVersion)

    return active ?? null
  }

  async createCoverage(
    associationId: string,
    input: CreateCoverageInput,
    context: AuditContext,
  ): Promise<ProgramDto> {
    const programId = await AppDataSource.transaction(async (manager) => {
      let fundId = input.fundId ?? null

      if (fundId) {
        const fund = await manager.findOne(Fund, {
          where: { id: fundId, associationId },
        })
        if (!fund) {
          throw new AppError(404, 'FUND_NOT_FOUND', 'El fondo indicado no existe.')
        }
      } else {
        const fund = await getFundForUpdate(manager, associationId, 'insurance')
        fundId = fund.id
      }

      const program = await manager.save(
        manager.create(Program, {
          associationId,
          fundId,
          code: input.code,
          name: input.name,
          coverageKind: input.coverageKind,
          administratorType: input.administratorType,
          insurerName: input.insurerName ?? null,
          active: input.active,
        }),
      )

      await manager.save(
        manager.create(ProgramVersion, {
          programId: program.id,
          version: 1,
          effectiveFrom: input.effectiveFrom ?? todayIso(),
          effectiveTo: input.effectiveTo ?? null,
          premiumMode: input.premiumMode,
          paymentTrigger: input.paymentTrigger,
          premiumAmountType: input.premiumAmountType,
          premiumAmount: input.premiumAmount,
          percentageBase: input.percentageBase ?? null,
          fixedDeathBenefit: input.fixedDeathBenefit ?? null,
          coverageDurationMonths: input.coverageDurationMonths ?? null,
          debtReliefEnabled: input.debtReliefEnabled,
          conditions: input.conditions,
          approvedBy: context.actorUserId,
        }),
      )

      return program.id
    })

    const created = await this.getCoverage(associationId, programId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.coverage_created',
      entitySchema: 'insurance',
      entityTable: 'programs',
      entityId: programId,
      after: {
        code: created.code,
        name: created.name,
        coverageKind: created.coverageKind,
        active: created.active,
        version: created.currentVersion?.version ?? 1,
        coverageLimit: created.currentVersion?.coverageLimit ?? '0.00',
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return created
  }

  async updateCoverage(
    associationId: string,
    programId: string,
    input: UpdateCoverageInput,
    context: AuditContext,
  ): Promise<ProgramDto> {
    const before = await this.getCoverage(associationId, programId)

    await AppDataSource.transaction(async (manager) => {
      const program = await manager.findOne(Program, {
        where: { id: programId, associationId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!program) {
        throw new AppError(404, 'COVERAGE_NOT_FOUND', 'El plan de seguro no existe.')
      }

      const versions = await manager.find(ProgramVersion, {
        where: { programId },
        order: { version: 'DESC' },
      })
      const latest = versions[0]

      if (!latest) {
        throw new AppError(409, 'COVERAGE_VERSION_MISSING', 'El plan no tiene versiones.')
      }

      const effectiveFrom = input.effectiveFrom ?? todayIso()
      if (effectiveFrom <= dateOnly(latest.effectiveFrom)) {
        throw new AppError(
          422,
          'COVERAGE_EFFECTIVE_DATE_INVALID',
          'La nueva versión debe comenzar después de la versión vigente.',
          [
            {
              field: 'effectiveFrom',
              message: `La versión ${latest.version} rige desde ${dateOnly(latest.effectiveFrom)}.`,
            },
          ],
        )
      }

      program.name = input.name ?? program.name
      program.coverageKind = input.coverageKind ?? program.coverageKind
      program.administratorType = input.administratorType ?? program.administratorType
      if (input.insurerName !== undefined) program.insurerName = input.insurerName
      if (input.active !== undefined) program.active = input.active
      await manager.save(program)

      if (!latest.effectiveTo || latest.effectiveTo > effectiveFrom) {
        // Se actualiza con SQL directo para no incrementar el @VersionColumn de
        // la versión histórica; `version` identifica la versión del plan, no
        // una edición optimista del registro.
        await manager.query(
          'UPDATE insurance.program_versions SET effective_to = $1 WHERE id = $2',
          [dayBefore(effectiveFrom), latest.id],
        )
      }

      await manager.save(
        manager.create(ProgramVersion, {
          programId,
          version: latest.version + 1,
          effectiveFrom,
          effectiveTo: input.effectiveTo ?? null,
          premiumMode: input.premiumMode ?? latest.premiumMode,
          paymentTrigger: input.paymentTrigger ?? latest.paymentTrigger,
          premiumAmountType: input.premiumAmountType ?? latest.premiumAmountType,
          premiumAmount: input.premiumAmount ?? latest.premiumAmount,
          percentageBase:
            input.percentageBase !== undefined ? input.percentageBase : latest.percentageBase,
          fixedDeathBenefit:
            input.fixedDeathBenefit !== undefined
              ? input.fixedDeathBenefit
              : latest.fixedDeathBenefit,
          coverageDurationMonths:
            input.coverageDurationMonths !== undefined
              ? input.coverageDurationMonths
              : latest.coverageDurationMonths,
          debtReliefEnabled:
            input.debtReliefEnabled !== undefined
              ? input.debtReliefEnabled
              : latest.debtReliefEnabled,
          conditions: input.conditions ?? (latest.conditions as Record<string, unknown>),
          approvedBy: context.actorUserId,
        }),
      )
    })

    const after = await this.getCoverage(associationId, programId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.coverage_version_created',
      entitySchema: 'insurance',
      entityTable: 'programs',
      entityId: programId,
      before: {
        name: before.name,
        active: before.active,
        version: before.currentVersion?.version ?? null,
      },
      after: {
        name: after.name,
        active: after.active,
        version: after.currentVersion?.version ?? null,
        effectiveFrom: after.currentVersion?.effectiveFrom ?? null,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async setCoverageStatus(
    associationId: string,
    programId: string,
    active: boolean,
    reason: string | undefined,
    context: AuditContext,
  ): Promise<ProgramDto> {
    const program = await AppDataSource.getRepository(Program).findOne({
      where: { id: programId, associationId },
    })
    if (!program) {
      throw new AppError(404, 'COVERAGE_NOT_FOUND', 'El plan de seguro no existe.')
    }

    const before = program.active
    program.active = active
    await AppDataSource.getRepository(Program).save(program)

    const after = await this.getCoverage(associationId, programId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.coverage_status_changed',
      entitySchema: 'insurance',
      entityTable: 'programs',
      entityId: programId,
      before: { active: before },
      after: { active },
      reason: reason ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  // -------------------------- Pólizas por socio --------------------------

  async listPolicies(
    associationId: string,
    query: ListPoliciesQuery,
    scope: { memberId: string | null; canSeeAll: boolean },
  ): Promise<{ data: PolicyDto[]; meta: { page: number; limit: number; total: number; totalPages: number } }> {
    const manager = AppDataSource.manager
    const qb = manager
      .createQueryBuilder(MemberCoverage, 'coverage')
      .innerJoinAndSelect('coverage.member', 'member')
      .innerJoinAndSelect('member.person', 'person')
      .innerJoinAndSelect('coverage.programVersion', 'version')
      .innerJoinAndSelect('version.program', 'program')
      .where('program.associationId = :associationId', { associationId })
      .andWhere('member.associationId = :associationId', { associationId })

    if (!scope.canSeeAll) {
      if (!scope.memberId) {
        const empty = { page: query.page, limit: query.limit, total: 0, totalPages: 0 }
        return { data: [], meta: empty }
      }
      qb.andWhere('coverage.memberId = :memberId', { memberId: scope.memberId })
    } else if (query.memberId) {
      qb.andWhere('coverage.memberId = :memberId', { memberId: query.memberId })
    }

    if (query.status) {
      qb.andWhere('coverage.status = :status', { status: query.status })
    }

    const [rows, total] = await qb
      .orderBy('coverage.createdAt', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount()

    const used = await usedClaimAmounts(manager, rows.map((row) => row.id))

    return {
      data: rows.map((row) => policyDto(row, used.get(row.id) ?? 0)),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    }
  }

  async getPolicy(associationId: string, policyId: string): Promise<PolicyDto> {
    const manager = AppDataSource.manager
    const policy = await manager
      .createQueryBuilder(MemberCoverage, 'coverage')
      .innerJoinAndSelect('coverage.member', 'member')
      .innerJoinAndSelect('member.person', 'person')
      .innerJoinAndSelect('coverage.programVersion', 'version')
      .innerJoinAndSelect('version.program', 'program')
      .where('coverage.id = :policyId', { policyId })
      .andWhere('program.associationId = :associationId', { associationId })
      .andWhere('member.associationId = :associationId', { associationId })
      .getOne()

    if (!policy) {
      throw new AppError(404, 'POLICY_NOT_FOUND', 'La póliza no existe en esta organización.')
    }

    const used = await usedClaimAmountForCoverage(manager, policy.id)
    return policyDto(policy, used)
  }

  async createPolicy(
    associationId: string,
    input: CreatePolicyInput,
    context: AuditContext,
  ): Promise<PolicyDto> {
    const policyId = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const member = await manager.findOne(Member, {
        where: { id: input.memberId, associationId },
      })
      if (!member) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      const version = await manager.findOne(ProgramVersion, {
        where: { id: input.programVersionId },
      })
      if (!version) {
        throw new AppError(404, 'COVERAGE_VERSION_NOT_FOUND', 'La versión del plan no existe.')
      }

      const program = await manager.findOne(Program, {
        where: { id: version.programId, associationId },
      })
      if (!program) {
        throw new AppError(404, 'COVERAGE_NOT_FOUND', 'El plan de seguro no pertenece a la organización.')
      }
      if (!program.active) {
        throw new AppError(409, 'COVERAGE_INACTIVE', 'El plan de seguro está inactivo.')
      }

      const startsOn = input.startsOn ?? todayIso()
      if (
        dateOnly(version.effectiveFrom) > startsOn ||
        (version.effectiveTo && dateOnly(version.effectiveTo) < startsOn)
      ) {
        throw new AppError(
          422,
          'COVERAGE_VERSION_NOT_EFFECTIVE',
          'La versión del plan no está vigente en la fecha de inicio de la póliza.',
        )
      }

      const endsOn =
        input.endsOn ??
        (version.coverageDurationMonths
          ? addMonths(startsOn, version.coverageDurationMonths)
          : null)

      if (endsOn && endsOn < startsOn) {
        throw new AppError(422, 'POLICY_DATES_INVALID', 'La fecha final no puede ser anterior a la inicial.')
      }

      const sequenceRows = await manager.query<Array<{ sequence: number }>>(
        `SELECT COALESCE(MAX((substring(coverage_code from '([0-9]+)$'))::int), 0) AS sequence
           FROM insurance.member_coverages
          WHERE coverage_code LIKE 'POL-%'`,
      )
      const next = Number(sequenceRows[0]?.sequence ?? 0) + 1
      const coverageCode = `POL-${new Date().getUTCFullYear()}-${String(next).padStart(6, '0')}`

      if (input.status === InsuranceCoverageStatus.ACTIVE) {
        const duplicate = await manager.findOne(MemberCoverage, {
          where: {
            memberId: input.memberId,
            programVersionId: input.programVersionId,
            status: InsuranceCoverageStatus.ACTIVE,
          },
          select: { id: true, coverageCode: true },
        })
        if (duplicate) {
          throw new AppError(
            409,
            'DUPLICATE_ACTIVE_POLICY',
            'El socio ya tiene una póliza activa para esta versión del plan.',
            [{ field: 'programVersionId', message: duplicate.coverageCode }],
          )
        }
      }

      const policy = await manager.save(
        manager.create(MemberCoverage, {
          memberId: input.memberId,
          programVersionId: input.programVersionId,
          relatedLoanId: input.relatedLoanId ?? null,
          coverageCode,
          startsOn,
          endsOn,
          status: input.status,
          approvedAt: input.status === InsuranceCoverageStatus.ACTIVE ? new Date() : null,
        }),
      )

      return policy.id
    })

    const created = await this.getPolicy(associationId, policyId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.policy_created',
      entitySchema: 'insurance',
      entityTable: 'member_coverages',
      entityId: policyId,
      after: {
        memberId: created.memberId,
        memberCode: created.memberCode,
        coverageCode: created.coverageCode,
        programId: created.program.id,
        status: created.status,
        startsOn: created.startsOn,
        endsOn: created.endsOn,
        coverageLimit: created.coverageLimit,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return created
  }

  async setPolicyStatus(
    associationId: string,
    policyId: string,
    input: PolicyStatusInput,
    context: AuditContext,
  ): Promise<PolicyDto> {
    const before = await this.getPolicy(associationId, policyId)
    const allowed = POLICY_TRANSITIONS[before.status] ?? []

    if (!allowed.includes(input.status)) {
      throw new AppError(
        409,
        'POLICY_STATUS_TRANSITION_INVALID',
        `No se puede pasar de "${before.status}" a "${input.status}".`,
        [{ field: 'status', message: `Transiciones permitidas: ${allowed.join(', ') || 'ninguna'}.` }],
      )
    }

    await AppDataSource.transaction(async (manager) => {
      const policy = await manager.findOne(MemberCoverage, {
        where: { id: policyId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!policy) {
        throw new AppError(404, 'POLICY_NOT_FOUND', 'La póliza no existe.')
      }

      policy.status = input.status
      if (input.status === InsuranceCoverageStatus.ACTIVE && !policy.approvedAt) {
        policy.approvedAt = new Date()
        policy.startsOn = policy.startsOn ?? todayIso()
      }
      if (input.status === InsuranceCoverageStatus.EXPIRED && !policy.endsOn) {
        policy.endsOn = todayIso()
      }
      await manager.save(policy)
    })

    const after = await this.getPolicy(associationId, policyId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.policy_status_changed',
      entitySchema: 'insurance',
      entityTable: 'member_coverages',
      entityId: policyId,
      before: { status: before.status },
      after: { status: after.status },
      reason: input.reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  // ----------------------------- Beneficiarios ---------------------------

  async listBeneficiaries(
    associationId: string,
    query: ListBeneficiariesQuery,
    scope: { memberId: string | null; canSeeAll: boolean },
  ) {
    const manager = AppDataSource.manager
    const qb = manager
      .createQueryBuilder(Beneficiary, 'beneficiary')
      .innerJoinAndSelect('beneficiary.person', 'person')
      .innerJoinAndSelect('beneficiary.member', 'member')
      .where('member.associationId = :associationId', { associationId })

    if (!scope.canSeeAll) {
      if (!scope.memberId) return { data: [], summary: null }
      qb.andWhere('beneficiary.memberId = :memberId', { memberId: scope.memberId })
    } else if (query.memberId) {
      qb.andWhere('beneficiary.memberId = :memberId', { memberId: query.memberId })
    }

    if (!query.includeInactive) {
      qb.andWhere('(beneficiary.validTo IS NULL OR beneficiary.validTo >= :today)', {
        today: todayIso(),
      })
    }

    const rows = await qb.orderBy('beneficiary.createdAt', 'ASC').getMany()
    const data = rows.map(beneficiaryDto)

    const summary =
      query.memberId || (!scope.canSeeAll && scope.memberId)
        ? {
            memberId: query.memberId ?? scope.memberId,
            count: data.filter((item) => !item.validTo || item.validTo >= todayIso()).length,
            totalPercentage: data
              .filter((item) => !item.validTo || item.validTo >= todayIso())
              .reduce((sum, item) => sum + Number(item.allocationPercent ?? 0), 0)
              .toFixed(2),
            complete: Number(
              data
                .filter((item) => !item.validTo || item.validTo >= todayIso())
                .reduce((sum, item) => sum + Number(item.allocationPercent ?? 0), 0)
                .toFixed(2),
            ) === 100,
            sensitiveFields: {
              identityNumber: 'never_returned',
              identityLast4: 'returned',
            },
          }
        : null

    return { data, summary }
  }

  async createBeneficiary(
    associationId: string,
    input: CreateBeneficiaryInput,
    context: AuditContext,
    canManage: boolean,
  ): Promise<BeneficiaryDto> {
    const beneficiaryId = await AppDataSource.transaction(async (manager) => {
      const member = await manager.findOne(Member, {
        where: { id: input.memberId, associationId },
      })
      if (!member) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      const activeRows = await manager
        .createQueryBuilder(Beneficiary, 'beneficiary')
        .select('COALESCE(SUM(beneficiary.allocationPercent), 0)', 'total')
        .where('beneficiary.memberId = :memberId', { memberId: input.memberId })
        .andWhere('(beneficiary.validTo IS NULL OR beneficiary.validTo >= :today)', {
          today: todayIso(),
        })
        .getRawOne<{ total: string }>()

      const currentTotal = Number(activeRows?.total ?? 0)
      const allocation = input.allocationPercent
        ? Number(input.allocationPercent)
        : Math.round((100 - currentTotal) * 100) / 100

      if (allocation <= 0) {
        throw new AppError(
          422,
          'BENEFICIARY_ALLOCATION_EXCEEDED',
          'La suma de porcentajes de los beneficiarios ya alcanzó el 100%.',
        )
      }

      if (currentTotal + allocation > 100.0001) {
        throw new AppError(
          422,
          'BENEFICIARY_ALLOCATION_EXCEEDED',
          'La suma de porcentajes de participación no puede superar el 100%.',
          [
            {
              field: 'allocationPercent',
              message: `Asignado actualmente: ${currentTotal.toFixed(2)}%; disponible: ${Math.max(100 - currentTotal, 0).toFixed(2)}%.`,
            },
          ],
        )
      }

      const names = personNamesFromInput(input)
      const identity = input.identityNumber?.trim() || null

      const person = await manager.save(
        manager.create(Person, {
          givenNames: names.givenNames,
          familyNames: names.familyNames,
          birthDate: input.birthDate ?? null,
          identityType: identity ? input.identityType ?? 'cedula' : input.identityType ?? null,
          identityCiphertext: identity ? encryptPii(identity) : null,
          identityLookupHmac: identity ? hmacHex(identity) : null,
          identityLast4: identity ? identity.slice(-4) : null,
        }),
      )

      const beneficiary = await manager.save(
        manager.create(Beneficiary, {
          memberId: input.memberId,
          personId: person.id,
          relationship: input.relationship,
          allocationPercent: allocation.toFixed(2),
          validFrom: input.validFrom ?? todayIso(),
          validTo: null,
          approvedBy: canManage ? context.actorUserId : null,
        }),
      )

      return beneficiary.id
    })

    const created = await this.getBeneficiary(associationId, beneficiaryId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.beneficiary_created',
      entitySchema: 'insurance',
      entityTable: 'beneficiaries',
      entityId: beneficiaryId,
      after: {
        memberId: created.memberId,
        relationship: created.relationship,
        allocationPercent: created.allocationPercent,
        reviewStatus: created.reviewStatus,
        identityProtected: created.identityProtected,
        identityLast4: created.identityLast4,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return created
  }

  async updateBeneficiary(
    associationId: string,
    beneficiaryId: string,
    input: UpdateBeneficiaryInput,
    context: AuditContext,
    canManage: boolean,
  ): Promise<BeneficiaryDto> {
    const before = await this.getBeneficiary(associationId, beneficiaryId)

    await AppDataSource.transaction(async (manager) => {
      const beneficiary = await manager
        .createQueryBuilder(Beneficiary, 'beneficiary')
        .innerJoinAndSelect('beneficiary.person', 'person')
        .innerJoinAndSelect('beneficiary.member', 'member')
        .where('beneficiary.id = :beneficiaryId', { beneficiaryId })
        .andWhere('member.associationId = :associationId', { associationId })
        .setLock('pessimistic_write')
        .getOne()

      if (!beneficiary) {
        throw new AppError(404, 'BENEFICIARY_NOT_FOUND', 'El beneficiario no existe.')
      }

      if (beneficiary.validTo && dateOnly(beneficiary.validTo) < todayIso()) {
        throw new AppError(409, 'BENEFICIARY_INACTIVE', 'El beneficiario está dado de baja.')
      }

      if (input.allocationPercent) {
        const totalRows = await manager
          .createQueryBuilder(Beneficiary, 'other')
          .select('COALESCE(SUM(other.allocationPercent), 0)', 'total')
          .where('other.memberId = :memberId', { memberId: beneficiary.memberId })
          .andWhere('other.id <> :beneficiaryId', { beneficiaryId })
          .andWhere('(other.validTo IS NULL OR other.validTo >= :today)', { today: todayIso() })
          .getRawOne<{ total: string }>()

        const total = Number(totalRows?.total ?? 0)
        if (total + Number(input.allocationPercent) > 100.0001) {
          throw new AppError(
            422,
            'BENEFICIARY_ALLOCATION_EXCEEDED',
            'La suma de porcentajes de participación no puede superar el 100%.',
            [
              {
                field: 'allocationPercent',
                message: `Otros beneficiarios suman ${total.toFixed(2)}%; disponible: ${Math.max(100 - total, 0).toFixed(2)}%.`,
              },
            ],
          )
        }
        beneficiary.allocationPercent = input.allocationPercent
      }

      if (input.relationship !== undefined) {
        beneficiary.relationship = input.relationship
      }

      const names =
        input.givenNames || input.familyNames || input.name
          ? personNamesFromInput({
              name: input.name,
              givenNames: input.givenNames ?? beneficiary.person.givenNames,
              familyNames: input.familyNames ?? beneficiary.person.familyNames,
            })
          : null

      if (names) {
        beneficiary.person.givenNames = names.givenNames
        beneficiary.person.familyNames = names.familyNames
      }
      if (input.birthDate !== undefined) {
        beneficiary.person.birthDate = input.birthDate
      }
      if (input.identityType !== undefined) {
        beneficiary.person.identityType = input.identityType
      }
      if (input.identityNumber !== undefined) {
        const identity = input.identityNumber?.trim() || null
        beneficiary.person.identityCiphertext = identity ? encryptPii(identity) : null
        beneficiary.person.identityLookupHmac = identity ? hmacHex(identity) : null
        beneficiary.person.identityLast4 = identity ? identity.slice(-4) : null
      }

      // Una modificación del propio socio vuelve a dejar el beneficiario en
      // revisión; un administrador con `insurance.collect` lo aprueba al guardar.
      beneficiary.approvedBy = canManage ? context.actorUserId : null
      await manager.save(beneficiary.person)
      await manager.save(beneficiary)
    })

    const after = await this.getBeneficiary(associationId, beneficiaryId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.beneficiary_updated',
      entitySchema: 'insurance',
      entityTable: 'beneficiaries',
      entityId: beneficiaryId,
      before: {
        relationship: before.relationship,
        allocationPercent: before.allocationPercent,
        reviewStatus: before.reviewStatus,
      },
      after: {
        relationship: after.relationship,
        allocationPercent: after.allocationPercent,
        reviewStatus: after.reviewStatus,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async deleteBeneficiary(
    associationId: string,
    beneficiaryId: string,
    context: AuditContext,
  ): Promise<BeneficiaryDto> {
    const before = await this.getBeneficiary(associationId, beneficiaryId)

    await AppDataSource.transaction(async (manager) => {
      const beneficiary = await manager
        .createQueryBuilder(Beneficiary, 'beneficiary')
        .innerJoinAndSelect('beneficiary.member', 'member')
        .where('beneficiary.id = :beneficiaryId', { beneficiaryId })
        .andWhere('member.associationId = :associationId', { associationId })
        .setLock('pessimistic_write')
        .getOne()

      if (!beneficiary) {
        throw new AppError(404, 'BENEFICIARY_NOT_FOUND', 'El beneficiario no existe.')
      }

      beneficiary.validTo = todayIso()
      await manager.save(beneficiary)
    })

    const after = await this.getBeneficiary(associationId, beneficiaryId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.beneficiary_deleted',
      entitySchema: 'insurance',
      entityTable: 'beneficiaries',
      entityId: beneficiaryId,
      before: {
        validFrom: before.validFrom,
        validTo: before.validTo,
        allocationPercent: before.allocationPercent,
      },
      after: {
        validFrom: after.validFrom,
        validTo: after.validTo,
        allocationPercent: after.allocationPercent,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async getBeneficiary(associationId: string, beneficiaryId: string): Promise<BeneficiaryDto> {
    const beneficiary = await AppDataSource.getRepository(Beneficiary)
      .createQueryBuilder('beneficiary')
      .innerJoinAndSelect('beneficiary.person', 'person')
      .innerJoinAndSelect('beneficiary.member', 'member')
      .where('beneficiary.id = :beneficiaryId', { beneficiaryId })
      .andWhere('member.associationId = :associationId', { associationId })
      .getOne()

    if (!beneficiary) {
      throw new AppError(404, 'BENEFICIARY_NOT_FOUND', 'El beneficiario no existe.')
    }

    return beneficiaryDto(beneficiary)
  }

  // ------------------------------- Reclamos ------------------------------

  async listClaims(
    associationId: string,
    query: ListClaimsQuery,
    scope: { memberId: string | null; canSeeAll: boolean },
  ): Promise<{ data: ClaimDto[]; meta: { page: number; limit: number; total: number; totalPages: number } }> {
    const manager = AppDataSource.manager
    const qb = manager
      .createQueryBuilder(BenefitClaim, 'claim')
      .innerJoinAndSelect('claim.member', 'member')
      .innerJoinAndSelect('member.person', 'person')
      .innerJoinAndSelect('claim.coverage', 'coverage')
      .innerJoinAndSelect('coverage.programVersion', 'version')
      .innerJoinAndSelect('version.program', 'program')
      .where('program.associationId = :associationId', { associationId })
      .andWhere('member.associationId = :associationId', { associationId })

    if (!scope.canSeeAll) {
      if (!scope.memberId) {
        return {
          data: [],
          meta: { page: query.page, limit: query.limit, total: 0, totalPages: 0 },
        }
      }
      qb.andWhere('claim.memberId = :memberId', { memberId: scope.memberId })
    } else if (query.memberId) {
      qb.andWhere('claim.memberId = :memberId', { memberId: query.memberId })
    }

    if (query.status) qb.andWhere('claim.status = :status', { status: query.status })
    if (query.coverageId) {
      qb.andWhere('claim.coverageId = :coverageId', { coverageId: query.coverageId })
    }

    const [rows, total] = await qb
      .orderBy('claim.reportedOn', 'DESC')
      .addOrderBy('claim.createdAt', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount()

    const used = await usedClaimAmounts(manager, [...new Set(rows.map((row) => row.coverageId))])

    return {
      data: rows.map((row) => claimDto(row, used.get(row.coverageId) ?? 0)),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    }
  }

  async getClaim(associationId: string, claimId: string): Promise<ClaimDto> {
    return claimDetail(AppDataSource.manager, associationId, claimId)
  }

  async createClaim(
    associationId: string,
    input: CreateClaimInput,
    context: AuditContext,
  ): Promise<ClaimDto> {
    const claimId = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const member = await manager.findOne(Member, {
        where: { id: input.memberId, associationId },
      })
      if (!member) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'El socio no existe en esta organización.')
      }

      const coverage = await manager
        .createQueryBuilder(MemberCoverage, 'coverage')
        .innerJoinAndSelect('coverage.programVersion', 'version')
        .innerJoinAndSelect('version.program', 'program')
        .where('coverage.id = :coverageId', { coverageId: input.coverageId })
        .andWhere('coverage.memberId = :memberId', { memberId: input.memberId })
        .andWhere('program.associationId = :associationId', { associationId })
        .getOne()

      if (!coverage) {
        throw new AppError(404, 'POLICY_NOT_FOUND', 'La póliza no existe para este socio.')
      }

      if (!coverage.programVersion.program.active) {
        throw new AppError(409, 'COVERAGE_INACTIVE', 'El plan de seguro está inactivo.')
      }

      if (!policyVigente(coverage, input.occurredOn)) {
        throw new AppError(
          422,
          'POLICY_NOT_ACTIVE',
          'La póliza no está vigente en la fecha del siniestro.',
          [
            {
              field: 'occurredOn',
              message: `Póliza ${coverage.coverageCode}: estado ${coverage.status}, vigencia ${coverage.startsOn ?? 'sin inicio'} a ${coverage.endsOn ?? 'sin fin'}.`,
            },
          ],
        )
      }

      const version = coverage.programVersion
      if (
        dateOnly(version.effectiveFrom) > input.occurredOn ||
        (version.effectiveTo && dateOnly(version.effectiveTo) < input.occurredOn)
      ) {
        throw new AppError(
          422,
          'COVERAGE_VERSION_NOT_EFFECTIVE',
          'La versión del plan no estaba vigente en la fecha del siniestro.',
        )
      }

      const limitCents = coverageLimitCents(version)
      if (limitCents <= 0) {
        throw new AppError(
          422,
          'COVERAGE_LIMIT_NOT_CONFIGURED',
          'La póliza no tiene un monto de cobertura configurado.',
        )
      }

      const usedCents = await usedClaimAmountForCoverage(manager, coverage.id)
      const availableCents = Math.max(limitCents - usedCents, 0)
      const requestedCents = moneyToCents(input.requestedAmount)

      if (requestedCents > availableCents) {
        throw new AppError(
          422,
          'CLAIM_EXCEEDS_COVERAGE',
          'El monto solicitado supera la cobertura disponible de la póliza.',
          [
            {
              field: 'requestedAmount',
              message: `Cobertura disponible: ${centsToMoney(availableCents)}; solicitado: ${centsToMoney(requestedCents)}.`,
            },
          ],
        )
      }

      if (input.beneficiaryId) {
        const beneficiary = await manager.findOne(Beneficiary, {
          where: { id: input.beneficiaryId, memberId: input.memberId },
        })
        if (!beneficiary || (beneficiary.validTo && dateOnly(beneficiary.validTo) < todayIso())) {
          throw new AppError(
            404,
            'BENEFICIARY_NOT_FOUND',
            'El beneficiario no existe o está inactivo para este socio.',
          )
        }
      }

      const reportedOn = input.reportedOn ?? todayIso()
      if (reportedOn < input.occurredOn) {
        throw new AppError(
          422,
          'CLAIM_REPORTED_BEFORE_EVENT',
          'La fecha de reporte no puede ser anterior a la fecha del siniestro.',
        )
      }

      const sequenceRows = await manager.query<Array<{ sequence: number }>>(
        `SELECT COALESCE(MAX((substring(claim_number from '([0-9]+)$'))::int), 0) AS sequence
           FROM insurance.benefit_claims
          WHERE claim_number LIKE 'SC-%'`,
      )
      const next = Number(sequenceRows[0]?.sequence ?? 0) + 1
      const claimNumber = `SC-${new Date().getUTCFullYear()}-${String(next).padStart(6, '0')}`

      const claim = await manager.save(
        manager.create(BenefitClaim, {
          claimNumber,
          memberId: input.memberId,
          coverageId: coverage.id,
          claimType: input.claimType,
          occurredOn: input.occurredOn,
          reportedOn,
          requestedAmount: input.requestedAmount,
          approvedAmount: null,
          status: InsuranceClaimStatus.SUBMITTED,
          reason: input.reason,
          createdBy: context.actorUserId ?? coverage.id,
          decidedBy: null,
          decidedAt: null,
        }),
      )

      await manager.save(
        manager.create(ClaimStatusEvent, {
          claimId: claim.id,
          fromStatus: null,
          toStatus: InsuranceClaimStatus.SUBMITTED,
          actorUserId: context.actorUserId ?? coverage.id,
          reason: input.reason,
          occurredAt: new Date(),
        }),
      )

      for (const fileId of input.documentIds) {
        await manager.save(
          manager.create(ClaimDocument, {
            claimId: claim.id,
            fileId,
            documentType: 'support',
            reviewStatus: 'pending',
            reviewedBy: null,
          }),
        )
      }

      return claim.id
    })

    const created = await claimDetail(AppDataSource.manager, associationId, claimId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.claim_created',
      entitySchema: 'insurance',
      entityTable: 'benefit_claims',
      entityId: claimId,
      after: {
        claimNumber: created.claimNumber,
        memberId: created.memberId,
        coverageId: created.coverageId,
        claimType: created.claimType,
        occurredOn: created.occurredOn,
        requestedAmount: created.requestedAmount,
        status: created.status,
      },
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return created
  }

  async advanceClaim(
    associationId: string,
    claimId: string,
    input: EvaluateClaimInput,
    context: AuditContext,
  ): Promise<ClaimDto> {
    const claim = await this.getClaimForUpdate(associationId, claimId)

    if (!CLAIM_OPEN_STATUSES.has(claim.status)) {
      throw new AppError(
        409,
        'CLAIM_STATUS_TRANSITION_INVALID',
        `El reclamo está en estado "${claim.status}" y no admite evaluación.`,
      )
    }

    let target = input.toStatus ?? null

    if (!target) {
      target =
        claim.status === InsuranceClaimStatus.SUBMITTED
          ? InsuranceClaimStatus.VERIFYING
          : claim.status === InsuranceClaimStatus.VERIFYING
            ? InsuranceClaimStatus.EVALUATING
            : null
    }

    if (!target) {
      throw new AppError(
        409,
        'CLAIM_APPROVAL_REQUIRED',
        'El reclamo ya está en evaluación; usa /approve para registrar el monto aprobado.',
      )
    }

    if (target === InsuranceClaimStatus.APPROVED) {
      if (claim.status !== InsuranceClaimStatus.EVALUATING) {
        throw new AppError(
          409,
          'CLAIM_EVALUATION_REQUIRED',
          'El reclamo debe estar en evaluación antes de aprobarse.',
        )
      }
      if (!input.approvedAmount) {
        throw new AppError(
          422,
          'APPROVED_AMOUNT_REQUIRED',
          'Debes indicar `approvedAmount` para aprobar el reclamo.',
        )
      }

      return this.approveClaim(
        associationId,
        claimId,
        { approvedAmount: input.approvedAmount, note: input.note },
        context,
      )
    }

    const valid =
      (claim.status === InsuranceClaimStatus.SUBMITTED &&
        (target === InsuranceClaimStatus.VERIFYING ||
          target === InsuranceClaimStatus.EVALUATING)) ||
      (claim.status === InsuranceClaimStatus.VERIFYING &&
        target === InsuranceClaimStatus.EVALUATING)

    if (!valid) {
      throw new AppError(
        409,
        'CLAIM_STATUS_TRANSITION_INVALID',
        `No se puede pasar de "${claim.status}" a "${target}".`,
      )
    }

    await AppDataSource.transaction(async (manager) => {
      const locked = await manager.findOne(BenefitClaim, {
        where: { id: claimId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!locked) {
        throw new AppError(404, 'CLAIM_NOT_FOUND', 'El reclamo no existe.')
      }

      const from = locked.status
      locked.status = target as InsuranceClaimStatus
      if (input.note) locked.reason = input.note
      await manager.save(locked)

      await manager.save(
        manager.create(ClaimStatusEvent, {
          claimId,
          fromStatus: from,
          toStatus: target as InsuranceClaimStatus,
          actorUserId: context.actorUserId ?? claimId,
          reason: input.note ?? null,
          occurredAt: new Date(),
        }),
      )
    })

    const after = await this.getClaim(associationId, claimId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.claim_status_changed',
      entitySchema: 'insurance',
      entityTable: 'benefit_claims',
      entityId: claimId,
      before: { status: claim.status },
      after: { status: after.status },
      reason: input.note ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async approveClaim(
    associationId: string,
    claimId: string,
    input: ApproveClaimInput,
    context: AuditContext,
  ): Promise<ClaimDto> {
    const before = await this.getClaimForUpdate(associationId, claimId)

    if (before.status !== InsuranceClaimStatus.EVALUATING) {
      throw new AppError(
        409,
        'CLAIM_EVALUATION_REQUIRED',
        'El reclamo debe estar en evaluación antes de aprobarse.',
      )
    }

    await AppDataSource.transaction(async (manager) => {
      const claim = await manager
        .createQueryBuilder(BenefitClaim, 'claim')
        .innerJoinAndSelect('claim.coverage', 'coverage')
        .innerJoinAndSelect('coverage.programVersion', 'version')
        .innerJoinAndSelect('version.program', 'program')
        .where('claim.id = :claimId', { claimId })
        .andWhere('program.associationId = :associationId', { associationId })
        .setLock('pessimistic_write')
        .getOne()

      if (!claim) {
        throw new AppError(404, 'CLAIM_NOT_FOUND', 'El reclamo no existe.')
      }

      const limitCents = coverageLimitCents(claim.coverage.programVersion)
      const usedCents = await usedClaimAmountForCoverage(manager, claim.coverageId, claimId)
      const availableCents = Math.max(limitCents - usedCents, 0)
      const approvedCents = moneyToCents(input.approvedAmount)
      const requestedCents = moneyToCents(claim.requestedAmount)

      if (approvedCents > requestedCents) {
        throw new AppError(
          422,
          'APPROVED_AMOUNT_EXCEEDS_REQUESTED',
          'El monto aprobado no puede superar el monto solicitado.',
        )
      }

      if (approvedCents > availableCents) {
        throw new AppError(
          422,
          'CLAIM_EXCEEDS_COVERAGE',
          'El monto aprobado supera la cobertura disponible de la póliza.',
          [
            {
              field: 'approvedAmount',
              message: `Cobertura disponible: ${centsToMoney(availableCents)}; aprobado: ${centsToMoney(approvedCents)}.`,
            },
          ],
        )
      }

      claim.status = InsuranceClaimStatus.APPROVED
      claim.approvedAmount = centsToMoney(approvedCents)
      claim.decidedBy = context.actorUserId
      claim.decidedAt = new Date()
      if (input.note) claim.reason = input.note
      await manager.save(claim)

      await manager.save(
        manager.create(ClaimStatusEvent, {
          claimId,
          fromStatus: before.status,
          toStatus: InsuranceClaimStatus.APPROVED,
          actorUserId: context.actorUserId ?? claimId,
          reason: input.note ?? null,
          occurredAt: new Date(),
        }),
      )
    })

    const after = await this.getClaim(associationId, claimId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.claim_approved',
      entitySchema: 'insurance',
      entityTable: 'benefit_claims',
      entityId: claimId,
      before: { status: before.status, approvedAmount: before.approvedAmount },
      after: {
        status: after.status,
        approvedAmount: after.approvedAmount,
        coverageLimit: after.coverageLimit,
        availableCoverage: after.availableCoverage,
      },
      reason: input.note ?? null,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async rejectClaim(
    associationId: string,
    claimId: string,
    input: RejectClaimInput,
    context: AuditContext,
  ): Promise<ClaimDto> {
    const before = await this.getClaimForUpdate(associationId, claimId)

    if (!CLAIM_OPEN_STATUSES.has(before.status)) {
      throw new AppError(
        409,
        'CLAIM_STATUS_TRANSITION_INVALID',
        `El reclamo está en estado "${before.status}" y no puede rechazarse.`,
      )
    }

    await AppDataSource.transaction(async (manager) => {
      const claim = await manager.findOne(BenefitClaim, {
        where: { id: claimId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!claim) {
        throw new AppError(404, 'CLAIM_NOT_FOUND', 'El reclamo no existe.')
      }

      claim.status = InsuranceClaimStatus.REJECTED
      claim.reason = input.reason
      claim.decidedBy = context.actorUserId
      claim.decidedAt = new Date()
      await manager.save(claim)

      await manager.save(
        manager.create(ClaimStatusEvent, {
          claimId,
          fromStatus: before.status,
          toStatus: InsuranceClaimStatus.REJECTED,
          actorUserId: context.actorUserId ?? claimId,
          reason: input.reason,
          occurredAt: new Date(),
        }),
      )
    })

    const after = await this.getClaim(associationId, claimId)

    await auditService.record({
      associationId,
      actorUserId: context.actorUserId,
      actorRoles: context.actorRoles,
      eventType: 'insurance.claim_rejected',
      entitySchema: 'insurance',
      entityTable: 'benefit_claims',
      entityId: claimId,
      before: { status: before.status },
      after: { status: after.status },
      reason: input.reason,
      requestId: context.requestId,
      ipAddress: context.ipAddress,
      userAgent: context.userAgent,
    })

    return after
  }

  async deliverClaim(
    associationId: string,
    claimId: string,
    input: DeliverClaimInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ): Promise<{
    claim: ClaimDto
    created: boolean
    accounting: {
      payoutId: string
      disbursementId: string
      journalEntryId: string
      journalEntryNumber: string
      amount: string
      cashBefore: string
      cashAfter: string
      fundCode: string
      ledgerBalanced: boolean
      debits: string
      credits: string
    } | null
  }> {
    const result = await AppDataSource.transaction(async (manager) => {
      await lockAssociation(manager, associationId)

      const reservation = await beginIdempotency(manager, {
        associationId,
        actorUserId: context.actorUserId,
        operation: 'insurance.claim.deliver',
        key: idempotencyKey ?? input.idempotencyKey,
        request: {
          claimId,
          paidAt: input.paidAt ?? null,
          method: input.method,
          beneficiaryId: input.beneficiaryId ?? null,
          destinationMasked: input.destinationMasked ?? null,
          note: input.note ?? null,
        },
      })

      if (reservation.existingResourceId) {
        return {
          claimId: reservation.existingResourceId,
          created: false,
          accounting: null,
        }
      }

      const claim = await manager
        .createQueryBuilder(BenefitClaim, 'claim')
        .innerJoinAndSelect('claim.coverage', 'coverage')
        .innerJoinAndSelect('coverage.programVersion', 'version')
        .innerJoinAndSelect('version.program', 'program')
        .where('claim.id = :claimId', { claimId })
        .andWhere('program.associationId = :associationId', { associationId })
        .setLock('pessimistic_write')
        .getOne()

      if (!claim) {
        throw new AppError(404, 'CLAIM_NOT_FOUND', 'El reclamo no existe en esta organización.')
      }

      if (claim.status !== InsuranceClaimStatus.APPROVED) {
        throw new AppError(
          409,
          'CLAIM_NOT_APPROVED',
          'Solo un reclamo aprobado puede liquidarse.',
        )
      }

      const existingPayout = await manager.findOne(ClaimPayout, { where: { claimId } })
      if (existingPayout) {
        await completeIdempotency(manager, reservation.record, claimId, 200)
        return { claimId, created: false, accounting: null }
      }

      const coverage = claim.coverage
      if (!policyVigente(coverage, dateOnly(claim.occurredOn))) {
        throw new AppError(
          422,
          'POLICY_NOT_ACTIVE',
          'La póliza no estaba vigente en la fecha del siniestro y no puede liquidarse.',
        )
      }

      if (coverage.status !== InsuranceCoverageStatus.ACTIVE) {
        throw new AppError(
          409,
          'POLICY_NOT_ACTIVE',
          'La póliza no está activa; no se puede liquidar el reclamo.',
        )
      }

      if (!coverage.programVersion.program.active) {
        throw new AppError(409, 'COVERAGE_INACTIVE', 'El plan de seguro está inactivo.')
      }

      const limitCents = coverageLimitCents(coverage.programVersion)
      const usedCents = await usedClaimAmountForCoverage(manager, coverage.id, claimId)
      const availableCents = Math.max(limitCents - usedCents, 0)
      const approvedCents = moneyToCents(claim.approvedAmount)

      if (approvedCents <= 0) {
        throw new AppError(422, 'CLAIM_AMOUNT_REQUIRED', 'El reclamo no tiene monto aprobado.')
      }

      if (approvedCents > availableCents) {
        throw new AppError(
          422,
          'CLAIM_EXCEEDS_COVERAGE',
          'El monto aprobado supera la cobertura disponible de la póliza.',
          [
            {
              field: 'approvedAmount',
              message: `Cobertura disponible: ${centsToMoney(availableCents)}; aprobado: ${centsToMoney(approvedCents)}.`,
            },
          ],
        )
      }

      if (input.beneficiaryId) {
        const beneficiary = await manager.findOne(Beneficiary, {
          where: { id: input.beneficiaryId, memberId: claim.memberId },
        })
        if (!beneficiary || (beneficiary.validTo && dateOnly(beneficiary.validTo) < todayIso())) {
          throw new AppError(
            404,
            'BENEFICIARY_NOT_FOUND',
            'El beneficiario no existe o está inactivo para este socio.',
          )
        }
      }

      const fund = await getFundForUpdate(manager, associationId, 'insurance')
      const accounts = await getFundAccounts(manager, fund)
      const bookedOn = input.paidAt ?? todayIso()
      await assertPeriodOpen(manager, fund.id, bookedOn)

      const cashBeforeCents = moneyToCents(await cashBalance(manager, accounts.cash.id))
      if (approvedCents > cashBeforeCents) {
        throw new AppError(
          422,
          'INSUFFICIENT_FUNDS',
          'El fondo de seguro no tiene saldo suficiente para liquidar el reclamo.',
          [
            {
              field: 'approvedAmount',
              message: `Caja disponible: ${centsToMoney(cashBeforeCents)}; liquidación: ${centsToMoney(approvedCents)}.`,
            },
          ],
        )
      }

      const entryNumber = await nextEntryNumber(manager, fund.id, fund.code)
      const { entry } = await createJournalEntry(manager, {
        fundId: fund.id,
        entryNumber,
        bookedOn,
        description: `Liquidación de reclamo ${claim.claimNumber}`,
        sourceType: 'insurance_claim_payout',
        sourceId: claim.id,
        status: FinanceJournalStatus.POSTED,
        createdBy: context.actorUserId ?? claim.id,
        postedBy: context.actorUserId ?? claim.id,
        lines: [
          {
            accountId: accounts.expense.id,
            memberId: claim.memberId,
            debitCents: approvedCents,
            creditCents: 0,
            note: `Reclamo ${claim.claimNumber}`,
          },
          {
            accountId: accounts.cash.id,
            memberId: claim.memberId,
            debitCents: 0,
            creditCents: approvedCents,
            note: `Reclamo ${claim.claimNumber}`,
          },
        ],
      })

      const disbursement = await manager.save(
        manager.create(Disbursement, {
          fundId: fund.id,
          cashAccountId: accounts.cashAccount.id,
          kind: 'insurance_claim',
          amount: centsToMoney(approvedCents),
          method: input.method,
          destinationMasked: input.destinationMasked ?? null,
          paymentReference: claim.claimNumber,
          status: 'executed',
          approvedBy: context.actorUserId,
          executedBy: context.actorUserId,
          executedAt: new Date(),
          journalEntryId: entry.id,
          idempotencyKeyHmac: idempotencyKey ? hmacHex(idempotencyKey) : null,
        }),
      )

      const payout = await manager.save(
        manager.create(ClaimPayout, {
          claimId,
          beneficiaryId: input.beneficiaryId ?? null,
          relatedLoanId: coverage.relatedLoanId,
          disbursementId: disbursement.id,
          amount: centsToMoney(approvedCents),
          status: 'paid',
        }),
      )

      const fromStatus = claim.status
      claim.status = InsuranceClaimStatus.PAID
      claim.decidedBy = claim.decidedBy ?? context.actorUserId
      claim.decidedAt = claim.decidedAt ?? new Date()
      await manager.save(claim)

      await manager.save(
        manager.create(ClaimStatusEvent, {
          claimId,
          fromStatus,
          toStatus: InsuranceClaimStatus.PAID,
          actorUserId: context.actorUserId ?? claim.id,
          reason: input.note ?? null,
          occurredAt: new Date(),
        }),
      )

      await completeIdempotency(manager, reservation.record, claimId, 201)

      return {
        claimId,
        created: true,
        accounting: {
          payoutId: payout.id,
          disbursementId: disbursement.id,
          journalEntryId: entry.id,
          journalEntryNumber: entry.entryNumber,
          amount: centsToMoney(approvedCents),
          cashBefore: centsToMoney(cashBeforeCents),
          cashAfter: centsToMoney(cashBeforeCents - approvedCents),
          fundCode: fund.code,
          ledgerBalanced: true,
          debits: centsToMoney(approvedCents),
          credits: centsToMoney(approvedCents),
        },
      }
    })

    const claim = await this.getClaim(associationId, claimId)

    if (result.created && result.accounting) {
      await auditService.record({
        associationId,
        actorUserId: context.actorUserId,
        actorRoles: context.actorRoles,
        eventType: 'insurance.claim_paid',
        entitySchema: 'insurance',
        entityTable: 'benefit_claims',
        entityId: claimId,
        after: {
          claimNumber: claim.claimNumber,
          amount: result.accounting.amount,
          fundCode: result.accounting.fundCode,
          cashBefore: result.accounting.cashBefore,
          cashAfter: result.accounting.cashAfter,
          journalEntryId: result.accounting.journalEntryId,
          journalEntryNumber: result.accounting.journalEntryNumber,
          disbursementId: result.accounting.disbursementId,
          payoutId: result.accounting.payoutId,
          ledgerBalanced: result.accounting.ledgerBalanced,
        },
        requestId: context.requestId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
      })
    }

    return { claim, created: result.created, accounting: result.accounting }
  }

  // ------------------------ Pagos iniciales / primas ---------------------

  async listInitialPayments(
    associationId: string,
    query: { memberId?: string; coverageId?: string; page: number; limit: number },
    scope: { memberId: string | null; canSeeAll: boolean },
  ) {
    const manager = AppDataSource.manager
    const qb = manager
      .createQueryBuilder(PremiumObligation, 'premium')
      .innerJoinAndSelect('premium.coverage', 'coverage')
      .innerJoinAndSelect('coverage.programVersion', 'version')
      .innerJoinAndSelect('version.program', 'program')
      .innerJoinAndSelect('coverage.member', 'member')
      .innerJoinAndSelect('member.person', 'person')
      .where('program.associationId = :associationId', { associationId })

    if (!scope.canSeeAll) {
      if (!scope.memberId) {
        return {
          data: [],
          meta: { page: query.page, limit: query.limit, total: 0, totalPages: 0 },
        }
      }
      qb.andWhere('coverage.memberId = :memberId', { memberId: scope.memberId })
    } else if (query.memberId) {
      qb.andWhere('coverage.memberId = :memberId', { memberId: query.memberId })
    }

    if (query.coverageId) {
      qb.andWhere('coverage.id = :coverageId', { coverageId: query.coverageId })
    }

    const [rows, total] = await qb
      .orderBy('premium.dueOn', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount()

    return {
      data: rows.map((row) => ({
        id: row.id,
        coverageId: row.coverageId,
        coverageCode: row.coverage.coverageCode,
        memberId: row.coverage.memberId,
        memberCode: row.coverage.member.memberCode,
        memberName: `${row.coverage.member.person.givenNames} ${row.coverage.member.person.familyNames}`.trim(),
        programName: row.coverage.programVersion.program.name,
        sequenceNo: row.sequenceNo,
        dueOn: dateOnly(row.dueOn),
        amountDue: row.amountDue,
        amountPaid: row.amountPaid,
        status: row.status,
        createdAt: isoOrNull(row.createdAt),
      })),
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    }
  }

  // ----------------------------- Propietarios ----------------------------

  async policyOwner(policyId: string, associationId: string): Promise<string> {
    const row = await AppDataSource.getRepository(MemberCoverage)
      .createQueryBuilder('coverage')
      .innerJoin('coverage.programVersion', 'version')
      .innerJoin('version.program', 'program')
      .select('coverage.memberId', 'memberId')
      .where('coverage.id = :policyId', { policyId })
      .andWhere('program.associationId = :associationId', { associationId })
      .getRawOne<{ memberId: string }>()

    if (!row) {
      throw new AppError(404, 'POLICY_NOT_FOUND', 'La póliza no existe en esta organización.')
    }

    return row.memberId
  }

  async beneficiaryOwner(beneficiaryId: string, associationId: string): Promise<string> {
    const row = await AppDataSource.getRepository(Beneficiary)
      .createQueryBuilder('beneficiary')
      .innerJoin('beneficiary.member', 'member')
      .select('beneficiary.memberId', 'memberId')
      .where('beneficiary.id = :beneficiaryId', { beneficiaryId })
      .andWhere('member.associationId = :associationId', { associationId })
      .getRawOne<{ memberId: string }>()

    if (!row) {
      throw new AppError(404, 'BENEFICIARY_NOT_FOUND', 'El beneficiario no existe.')
    }

    return row.memberId
  }

  async claimOwner(claimId: string, associationId: string): Promise<string> {
    const row = await AppDataSource.getRepository(BenefitClaim)
      .createQueryBuilder('claim')
      .innerJoin('claim.coverage', 'coverage')
      .innerJoin('coverage.programVersion', 'version')
      .innerJoin('version.program', 'program')
      .select('claim.memberId', 'memberId')
      .where('claim.id = :claimId', { claimId })
      .andWhere('program.associationId = :associationId', { associationId })
      .getRawOne<{ memberId: string }>()

    if (!row) {
      throw new AppError(404, 'CLAIM_NOT_FOUND', 'El reclamo no existe en esta organización.')
    }

    return row.memberId
  }

  private async getClaimForUpdate(associationId: string, claimId: string): Promise<ClaimDto> {
    const claim = await claimDetail(AppDataSource.manager, associationId, claimId)
    return claim
  }
}

export const insuranceService = new InsuranceService()
