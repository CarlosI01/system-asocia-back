import type { Request } from 'express'
import {
  findMemberIdForUser,
  hasAnyPermission,
} from '../authorization/authorization.service'
import { AppError } from '../../utils/AppError'
import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import { insuranceService } from './insurance.service'
import {
  approveClaimSchema,
  createBeneficiarySchema,
  createClaimSchema,
  createCoverageSchema,
  createPolicySchema,
  deliverClaimSchema,
  evaluateClaimSchema,
  idParamSchema,
  listBeneficiariesQuerySchema,
  listClaimsQuerySchema,
  listCoveragesQuerySchema,
  listInitialPaymentsQuerySchema,
  listPoliciesQuerySchema,
  parseInsuranceInput,
  policyStatusSchema,
  rejectClaimSchema,
  updateBeneficiarySchema,
  updateCoverageSchema,
  type ApproveClaimInput,
  type CreateBeneficiaryInput,
  type CreateClaimInput,
  type CreateCoverageInput,
  type CreatePolicyInput,
  type DeliverClaimInput,
  type EvaluateClaimInput,
  type ListBeneficiariesQuery,
  type ListClaimsQuery,
  type ListCoveragesQuery,
  type ListInitialPaymentsQuery,
  type ListPoliciesQuery,
  type PolicyStatusInput,
  type RejectClaimInput,
  type UpdateBeneficiaryInput,
  type UpdateCoverageInput,
} from './insurance.schema'

export const FULL_INSURANCE_ACCESS_PERMISSIONS = ['insurance.collect', 'members.manage'] as const

function userIdFrom(req: Request): string {
  if (!req.user) {
    throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
  }

  return req.user.sub
}

function idFrom(req: Request, name: string): string {
  const value = (req.params as Record<string, string | undefined>)[name]
  return parseInsuranceInput(idParamSchema, value)
}

async function insuranceScope(req: Request) {
  const associationId = associationIdFrom(req)
  const canSeeAll = hasAnyPermission(req.authz!, [...FULL_INSURANCE_ACCESS_PERMISSIONS])
  const memberId = canSeeAll
    ? null
    : await findMemberIdForUser(userIdFrom(req), associationId)

  return { associationId, canSeeAll, memberId }
}

function assertMemberScope(
  scope: { canSeeAll: boolean; memberId: string | null },
  requestedMemberId: string | undefined,
): string | null {
  if (scope.canSeeAll) return requestedMemberId ?? null

  if (!scope.memberId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'El usuario no tiene un socio vinculado para consultar información de seguro.',
    )
  }

  if (requestedMemberId && requestedMemberId !== scope.memberId) {
    throw new AppError(403, 'FORBIDDEN', 'No puedes consultar información de otro socio.')
  }

  return scope.memberId
}

export const insuranceController = {
  // ------------------------------ Coberturas -----------------------------

  listCoverages: asyncHandler(async (req, res) => {
    const query = parseInsuranceInput(listCoveragesQuerySchema, req.query) as ListCoveragesQuery
    const data = await insuranceService.listCoverages(associationIdFrom(req), {
      active: query.active,
      includeVersions: query.includeVersions,
    })

    res.status(200).json({ data, traceId: req.traceId })
  }),

  getCoverage: asyncHandler(async (req, res) => {
    const data = await insuranceService.getCoverage(
      associationIdFrom(req),
      idFrom(req, 'programId'),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  getActivePolicy: asyncHandler(async (req, res) => {
    const data = await insuranceService.getActivePolicy(associationIdFrom(req))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  createCoverage: asyncHandler(async (req, res) => {
    const data = await insuranceService.createCoverage(
      associationIdFrom(req),
      req.body as CreateCoverageInput,
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  updateCoverage: asyncHandler(async (req, res) => {
    const data = await insuranceService.updateCoverage(
      associationIdFrom(req),
      idFrom(req, 'programId'),
      req.body as UpdateCoverageInput,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  setCoverageStatus: asyncHandler(async (req, res) => {
    const body = req.body as { active: boolean; reason?: string }
    const data = await insuranceService.setCoverageStatus(
      associationIdFrom(req),
      idFrom(req, 'programId'),
      body.active,
      body.reason,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  putPolicyPlan: asyncHandler(async (req, res) => {
    const body = req.body as UpdateCoverageInput & { programId: string }
    const { programId, ...input } = body
    const data = await insuranceService.updateCoverage(
      associationIdFrom(req),
      programId,
      input,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  // ------------------------------ Pólizas --------------------------------

  listPolicies: asyncHandler(async (req, res) => {
    const query = parseInsuranceInput(listPoliciesQuerySchema, req.query) as ListPoliciesQuery
    const scope = await insuranceScope(req)
    const memberId = assertMemberScope(scope, query.memberId)
    const result = await insuranceService.listPolicies(
      scope.associationId,
      { ...query, memberId: memberId ?? undefined },
      { memberId: scope.memberId, canSeeAll: scope.canSeeAll },
    )

    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),

  getPolicy: asyncHandler(async (req, res) => {
    const data = await insuranceService.getPolicy(associationIdFrom(req), idFrom(req, 'policyId'))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  createPolicy: asyncHandler(async (req, res) => {
    const data = await insuranceService.createPolicy(
      associationIdFrom(req),
      req.body as CreatePolicyInput,
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  setPolicyStatus: asyncHandler(async (req, res) => {
    const data = await insuranceService.setPolicyStatus(
      associationIdFrom(req),
      idFrom(req, 'policyId'),
      req.body as PolicyStatusInput,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  // ---------------------------- Beneficiarios ----------------------------

  listBeneficiaries: asyncHandler(async (req, res) => {
    const query = parseInsuranceInput(
      listBeneficiariesQuerySchema,
      req.query,
    ) as ListBeneficiariesQuery
    const scope = await insuranceScope(req)
    const memberId = assertMemberScope(scope, query.memberId)
    const result = await insuranceService.listBeneficiaries(
      scope.associationId,
      { ...query, memberId: memberId ?? undefined },
      { memberId: scope.memberId, canSeeAll: scope.canSeeAll },
    )

    res.status(200).json({
      data: result.data,
      meta: { summary: result.summary },
      traceId: req.traceId,
    })
  }),

  createBeneficiary: asyncHandler(async (req, res) => {
    const scope = await insuranceScope(req)
    assertMemberScope(scope, (req.body as CreateBeneficiaryInput).memberId)
    const data = await insuranceService.createBeneficiary(
      scope.associationId,
      req.body as CreateBeneficiaryInput,
      auditContextFrom(req),
      scope.canSeeAll,
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  getBeneficiary: asyncHandler(async (req, res) => {
    const data = await insuranceService.getBeneficiary(
      associationIdFrom(req),
      idFrom(req, 'beneficiaryId'),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  updateBeneficiary: asyncHandler(async (req, res) => {
    const scope = await insuranceScope(req)
    const data = await insuranceService.updateBeneficiary(
      scope.associationId,
      idFrom(req, 'beneficiaryId'),
      req.body as UpdateBeneficiaryInput,
      auditContextFrom(req),
      scope.canSeeAll,
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  deleteBeneficiary: asyncHandler(async (req, res) => {
    const data = await insuranceService.deleteBeneficiary(
      associationIdFrom(req),
      idFrom(req, 'beneficiaryId'),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  // ------------------------------- Reclamos ------------------------------

  listClaims: asyncHandler(async (req, res) => {
    const query = parseInsuranceInput(listClaimsQuerySchema, req.query) as ListClaimsQuery
    const scope = await insuranceScope(req)
    const memberId = assertMemberScope(scope, query.memberId)
    const result = await insuranceService.listClaims(
      scope.associationId,
      { ...query, memberId: memberId ?? undefined },
      { memberId: scope.memberId, canSeeAll: scope.canSeeAll },
    )

    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),

  getClaim: asyncHandler(async (req, res) => {
    const data = await insuranceService.getClaim(associationIdFrom(req), idFrom(req, 'claimId'))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  createClaim: asyncHandler(async (req, res) => {
    const data = await insuranceService.createClaim(
      associationIdFrom(req),
      req.body as CreateClaimInput,
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  evaluateClaim: asyncHandler(async (req, res) => {
    const data = await insuranceService.advanceClaim(
      associationIdFrom(req),
      idFrom(req, 'claimId'),
      req.body as EvaluateClaimInput,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  advanceClaim: asyncHandler(async (req, res) => {
    const data = await insuranceService.advanceClaim(
      associationIdFrom(req),
      idFrom(req, 'claimId'),
      req.body as EvaluateClaimInput,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  approveClaim: asyncHandler(async (req, res) => {
    const data = await insuranceService.approveClaim(
      associationIdFrom(req),
      idFrom(req, 'claimId'),
      req.body as ApproveClaimInput,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  rejectClaim: asyncHandler(async (req, res) => {
    const data = await insuranceService.rejectClaim(
      associationIdFrom(req),
      idFrom(req, 'claimId'),
      req.body as RejectClaimInput,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  deliverClaim: asyncHandler(async (req, res) => {
    const result = await insuranceService.deliverClaim(
      associationIdFrom(req),
      idFrom(req, 'claimId'),
      req.body as DeliverClaimInput,
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )

    res.status(result.created ? 201 : 200).json({
      data: result.claim,
      accounting: result.accounting,
      traceId: req.traceId,
    })
  }),

  listInitialPayments: asyncHandler(async (req, res) => {
    const query = parseInsuranceInput(
      listInitialPaymentsQuerySchema,
      req.query,
    ) as ListInitialPaymentsQuery
    const scope = await insuranceScope(req)
    const memberId = assertMemberScope(scope, query.memberId)
    const result = await insuranceService.listInitialPayments(
      scope.associationId,
      { ...query, memberId: memberId ?? undefined },
      { memberId: scope.memberId, canSeeAll: scope.canSeeAll },
    )

    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),
}

export const insuranceSchemas = {
  createCoverageSchema,
  updateCoverageSchema,
  createPolicySchema,
  policyStatusSchema,
  createBeneficiarySchema,
  updateBeneficiarySchema,
  createClaimSchema,
  evaluateClaimSchema,
  approveClaimSchema,
  rejectClaimSchema,
  deliverClaimSchema,
}
