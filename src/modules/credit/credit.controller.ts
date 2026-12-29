import type { Request } from 'express'
import {
  findMemberIdForUser,
  hasAnyPermission,
} from '../authorization/authorization.service'
import { AppError } from '../../utils/AppError'
import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import {
  accrualSimulationSchema,
  applicationSupportDocumentTypeSchema,
  committeeDecisionSchema,
  committeeReviewSchema,
  createApplicationSchema,
  createExtensionRequestSchema,
  createPolicySchema,
  decisionSchema,
  disburseSchema,
  evaluateApplicationSchema,
  evaluateEligibilitySchema,
  idParamSchema,
  listApplicationsQuerySchema,
  listExtensionRequestsQuerySchema,
  listLoansQuerySchema,
  listNominaQuerySchema,
  loanPaymentSchema,
  managementReviewSchema,
  parseCreditInput,
  policyStatusSchema,
  presidencyDecisionSchema,
  receiveWindowApplicationSchema,
  recommendationSchema,
  registerApplicationDocumentSchema,
  requestDocumentsSchema,
  reviewExtensionRequestSchema,
  submitOfficialCreditRequestSchema,
  updateApplicationSchema,
  updatePolicySchema,
  uploadSignedDocumentSchema,
  type AccrualSimulationInput,
  type CommitteeDecisionInput,
  type CommitteeReviewInput,
  type ManagementReviewInput,
  type ReceiveWindowApplicationInput,
  type CreateApplicationInput,
  type CreateExtensionRequestInput,
  type CreatePolicyInput,
  type DecisionInput,
  type DisburseInput,
  type EvaluateApplicationInput,
  type EvaluateEligibilityInput,
  type ListApplicationsQuery,
  type ListExtensionRequestsQuery,
  type ListLoansQuery,
  type ListNominaQuery,
  type LoanPaymentInput,
  type PolicyStatusInput,
  type PresidencyDecisionInput,
  type RecommendationInput,
  type RegisterApplicationDocumentInput,
  type RequestDocumentsInput,
  type ReviewExtensionRequestInput,
  type SubmitOfficialCreditRequestInput,
  type UpdateApplicationInput,
  type UpdatePolicyInput,
  type UploadSignedDocumentInput,
} from './credit.schema'
import { creditService } from './credit.service'
import {
  parseInput as parseProfitInput,
  profitDistributionIdSchema,
  profitDistributionListSchema,
  profitDistributionSchema,
  type ProfitDistributionInput,
  type ProfitDistributionListQuery,
} from './profit-distribution.schema'
import { profitDistributionService } from './profit-distribution.service'

const FULL_CREDIT_ACCESS_PERMISSIONS = [
  'loans.read',
  'loans.collect',
  'loans.disburse',
  'loans.evaluate',
  'loans.recommend',
  'loans.decide',
  'loans.committee_approve',
  'loans.presidency_approve',
  'loans.policy',
  'members.manage',
] as const

function userIdFrom(req: Request): string {
  if (!req.user) {
    throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
  }

  return req.user.sub
}

function idFrom(req: Request, name = 'id'): string {
  const value = (req.params as Record<string, string | undefined>)[name]
  return parseCreditInput(idParamSchema, value)
}

async function applicationScope(req: Request) {
  const associationId = associationIdFrom(req)
  const canSeeAll = hasAnyPermission(req.authz!, [
    ...FULL_CREDIT_ACCESS_PERMISSIONS,
  ])
  const memberId = canSeeAll
    ? null
    : await findMemberIdForUser(userIdFrom(req), associationId)

  return { associationId, canSeeAll, memberId }
}

export const creditController = {
  // ----------------------------- Políticas -------------------------------

  listPolicies: asyncHandler(async (req, res) => {
    const data = await creditService.listPolicies(associationIdFrom(req))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  getSettings: asyncHandler(async (req, res) => {
    const data = await creditService.getSettings(associationIdFrom(req))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  createPolicy: asyncHandler(async (req, res) => {
    const associationId = associationIdFrom(req)
    const data = await creditService.createPolicy(
      associationId,
      req.body as CreatePolicyInput,
      auditContextFrom(req),
    )

    res.status(201).json({ data, traceId: req.traceId })
  }),

  updatePolicy: asyncHandler(async (req, res) => {
    const associationId = associationIdFrom(req)
    const data = await creditService.updatePolicy(
      associationId,
      idFrom(req, 'policyId'),
      req.body as UpdatePolicyInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  setPolicyStatus: asyncHandler(async (req, res) => {
    const associationId = associationIdFrom(req)
    const data = await creditService.setPolicyStatus(
      associationId,
      idFrom(req, 'policyId'),
      req.body as PolicyStatusInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  // ---------------------------- Elegibilidad -----------------------------

  evaluateEligibility: asyncHandler(async (req, res) => {
    const associationId = associationIdFrom(req)
    const input = req.body as EvaluateEligibilityInput

    if (!hasAnyPermission(req.authz!, [...FULL_CREDIT_ACCESS_PERMISSIONS])) {
      const ownMemberId = await findMemberIdForUser(userIdFrom(req), associationId)
      if (!ownMemberId || ownMemberId !== input.memberId) {
        throw new AppError(403, 'FORBIDDEN', 'No puedes evaluar la elegibilidad de otro socio.')
      }
    }

    const data = await creditService.evaluateEligibility(
      associationId,
      input,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  // ----------------------------- Solicitudes -----------------------------

  // Flujo administrativo Ventanilla → Comité → Gerencia/Desembolso

  listWindowMembers: asyncHandler(async (req, res) => {
    const data = await creditService.listWindowMembers(associationIdFrom(req))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  receiveWindowApplication: asyncHandler(async (req, res) => {
    const input = parseCreditInput(
      receiveWindowApplicationSchema,
      req.body,
    ) as ReceiveWindowApplicationInput
    const data = await creditService.receiveWindowApplication(
      associationIdFrom(req),
      input,
      auditContextFrom(req),
    )

    res.status(201).json({ data, traceId: req.traceId })
  }),

  listWindowApplications: asyncHandler(async (req, res) => {
    const query = parseCreditInput(listApplicationsQuerySchema, req.query) as ListApplicationsQuery
    const result = await creditService.listWindowApplications(associationIdFrom(req), query)

    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),

  submitOfficialRequest: asyncHandler(async (req, res) => {
    const input = parseCreditInput(
      submitOfficialCreditRequestSchema,
      req.body,
    ) as SubmitOfficialCreditRequestInput
    const data = await creditService.submitOfficialCreditRequest(
      associationIdFrom(req),
      input,
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  listCommitteeApplications: asyncHandler(async (req, res) => {
    const data = await creditService.listCommitteeApplications(associationIdFrom(req))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  committeeReview: asyncHandler(async (req, res) => {
    const input = parseCreditInput(committeeReviewSchema, req.body) as CommitteeReviewInput
    const data = await creditService.committeeReview(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      input,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  listManagementApplications: asyncHandler(async (req, res) => {
    const data = await creditService.listManagementApplications(associationIdFrom(req))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  managementReview: asyncHandler(async (req, res) => {
    const input = parseCreditInput(managementReviewSchema, req.body) as ManagementReviewInput
    const data = await creditService.managementReview(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      input,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  uploadSignedDocument: asyncHandler(async (req, res) => {
    const input = parseCreditInput(
      uploadSignedDocumentSchema,
      req.body,
    ) as UploadSignedDocumentInput
    const data = await creditService.uploadSignedDocument(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      input,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  downloadApplicationDocument: asyncHandler(async (req, res) => {
    const documentType = parseCreditInput(
      applicationSupportDocumentTypeSchema,
      (req.params as Record<string, string | undefined>).documentType,
    )
    const file = await creditService.getApplicationSupportDocumentFile(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      documentType,
    )
    const downloadParam = req.query.download
    const download = downloadParam === 'true' || downloadParam === '1'

    res.setHeader('Content-Type', file.contentType)
    res.setHeader('Content-Length', String(file.buffer.length))
    res.setHeader(
      'Content-Disposition',
      `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    )
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.status(200).send(file.buffer)
  }),

  downloadSignedDocument: asyncHandler(async (req, res) => {
    const requestedType =
      typeof req.query.type === 'string' && req.query.type.trim()
        ? req.query.type.trim()
        : null
    const file = await creditService.getSignedDocumentFile(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      requestedType,
    )
    const inline =
      req.query.inline === '1' ||
      req.query.inline === 'true' ||
      req.query.disposition === 'inline'

    res.setHeader('Content-Type', file.contentType)
    res.setHeader('Content-Length', String(file.buffer.length))
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    )
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.status(200).send(file.buffer)
  }),

  listApplications: asyncHandler(async (req, res) => {
    const query = parseCreditInput(listApplicationsQuerySchema, req.query) as ListApplicationsQuery
    const scope = await applicationScope(req)
    const result = await creditService.listApplications(scope.associationId, query, {
      memberId: scope.memberId,
      canSeeAll: scope.canSeeAll,
    })

    res.status(200).json({
      data: result.data,
      meta: result.meta,
      traceId: req.traceId,
    })
  }),

  getApplication: asyncHandler(async (req, res) => {
    const data = await creditService.getApplication(associationIdFrom(req), idFrom(req, 'applicationId'))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  createApplication: asyncHandler(async (req, res) => {
    const scope = await applicationScope(req)
    const data = await creditService.createApplication(
      scope.associationId,
      req.body as CreateApplicationInput,
      { memberId: scope.memberId, canSeeAll: scope.canSeeAll },
      auditContextFrom(req),
    )

    res.status(201).json({ data, traceId: req.traceId })
  }),

  updateApplication: asyncHandler(async (req, res) => {
    const data = await creditService.updateApplication(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      req.body as UpdateApplicationInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  submitApplication: asyncHandler(async (req, res) => {
    const data = await creditService.submitApplication(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  requestDocuments: asyncHandler(async (req, res) => {
    const data = await creditService.requestApplicationDocuments(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      req.body as RequestDocumentsInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  evaluateApplication: asyncHandler(async (req, res) => {
    const data = await creditService.evaluateApplication(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      req.body as EvaluateApplicationInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  recommendApplication: asyncHandler(async (req, res) => {
    const data = await creditService.recommendApplication(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      req.body as RecommendationInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  decideApplication: asyncHandler(async (req, res) => {
    const data = await creditService.decideApplication(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      req.body as DecisionInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  registerDocument: asyncHandler(async (req, res) => {
    const input = parseCreditInput(
      registerApplicationDocumentSchema,
      req.body,
    ) as RegisterApplicationDocumentInput
    const data = await creditService.registerApplicationDocument(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      input,
      auditContextFrom(req),
    )

    res.status(201).json({ data, traceId: req.traceId })
  }),

  committeeDecision: asyncHandler(async (req, res) => {
    const input = parseCreditInput(
      committeeDecisionSchema,
      req.body,
    ) as CommitteeDecisionInput
    const data = await creditService.committeeDecision(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      input,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  presidencyDecision: asyncHandler(async (req, res) => {
    const input = parseCreditInput(
      presidencyDecisionSchema,
      req.body,
    ) as PresidencyDecisionInput
    const data = await creditService.presidencyDecision(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      input,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  listExtensionRequests: asyncHandler(async (req, res) => {
    const query = parseCreditInput(
      listExtensionRequestsQuerySchema,
      req.query,
    ) as ListExtensionRequestsQuery
    const scope = await applicationScope(req)
    const result = await creditService.listExtensionRequests(scope.associationId, query, {
      memberId: scope.memberId,
      canSeeAll: scope.canSeeAll,
    })

    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),

  createExtensionRequest: asyncHandler(async (req, res) => {
    const input = parseCreditInput(
      createExtensionRequestSchema,
      req.body,
    ) as CreateExtensionRequestInput
    const data = await creditService.createExtensionRequest(
      associationIdFrom(req),
      idFrom(req, 'loanId'),
      idFrom(req, 'installmentId'),
      input,
      auditContextFrom(req),
    )

    res.status(201).json({ data, traceId: req.traceId })
  }),

  reviewExtensionRequest: asyncHandler(async (req, res) => {
    const input = parseCreditInput(
      reviewExtensionRequestSchema,
      req.body,
    ) as ReviewExtensionRequestInput
    const data = await creditService.reviewExtensionRequest(
      associationIdFrom(req),
      idFrom(req, 'requestId'),
      input,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  disburseApplication: asyncHandler(async (req, res) => {
    const result = await creditService.disburseApplication(
      associationIdFrom(req),
      idFrom(req, 'applicationId'),
      req.body as DisburseInput,
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )

    res
      .status(result.created ? 201 : 200)
      .json({ data: result.loan, traceId: req.traceId })
  }),

  // ------------------------------ Préstamos ------------------------------

  listLoans: asyncHandler(async (req, res) => {
    const query = parseCreditInput(listLoansQuerySchema, req.query) as ListLoansQuery
    const scope = await applicationScope(req)
    const result = await creditService.listLoans(scope.associationId, query, {
      memberId: scope.memberId,
      canSeeAll: scope.canSeeAll,
    })

    res.status(200).json({
      data: result.data,
      meta: result.meta,
      traceId: req.traceId,
    })
  }),

  getNomina: asyncHandler(async (req, res) => {
    const query = parseCreditInput(listNominaQuerySchema, req.query) as ListNominaQuery
    const scope = await applicationScope(req)
    const result = await creditService.getNominaCuotas(scope.associationId, query, {
      memberId: scope.memberId,
      canSeeAll: scope.canSeeAll,
    })

    res.status(200).json({
      data: result.data,
      meta: result.meta,
      traceId: req.traceId,
    })
  }),

  getLoan: asyncHandler(async (req, res) => {
    const data = await creditService.getLoan(associationIdFrom(req), idFrom(req, 'loanId'))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  getSchedule: asyncHandler(async (req, res) => {
    const data = await creditService.getSchedule(associationIdFrom(req), idFrom(req, 'loanId'))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  getAccruals: asyncHandler(async (req, res) => {
    const data = await creditService.getAccruals(associationIdFrom(req), idFrom(req, 'loanId'))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  getLoanReceipts: asyncHandler(async (req, res) => {
    const data = await creditService.getLoanReceipts(associationIdFrom(req), idFrom(req, 'loanId'))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  simulateAccruals: asyncHandler(async (req, res) => {
    const data = await creditService.simulateAccruals(
      associationIdFrom(req),
      idFrom(req, 'loanId'),
      req.body as AccrualSimulationInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  payLoan: asyncHandler(async (req, res) => {
    const result = await creditService.recordLoanPayment(
      associationIdFrom(req),
      idFrom(req, 'loanId'),
      req.body as LoanPaymentInput,
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )

    res
      .status(result.created ? 201 : 200)
      .json({ data: result.receipt, traceId: req.traceId })
  }),

  getReceipt: asyncHandler(async (req, res) => {
    const data = await creditService.getReceipt(
      associationIdFrom(req),
      idFrom(req, 'receiptId'),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  previewProfitDistribution: asyncHandler(async (req, res) => {
    const input = parseProfitInput(
      profitDistributionSchema,
      req.body,
    ) as ProfitDistributionInput
    const data = await profitDistributionService.preview(
      associationIdFrom(req),
      input,
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  createProfitDistribution: asyncHandler(async (req, res) => {
    const input = parseProfitInput(
      profitDistributionSchema,
      req.body,
    ) as ProfitDistributionInput
    const result = await profitDistributionService.post(
      associationIdFrom(req),
      input,
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )
    const data = await profitDistributionService.get(
      associationIdFrom(req),
      result.batchId,
    )

    res.status(result.created ? 201 : 200).json({ data, traceId: req.traceId })
  }),

  listProfitDistributions: asyncHandler(async (req, res) => {
    const query = parseProfitInput(
      profitDistributionListSchema,
      req.query,
    ) as ProfitDistributionListQuery
    const result = await profitDistributionService.list(
      associationIdFrom(req),
      query,
    )

    res.status(200).json({
      data: result.data,
      meta: result.meta,
      traceId: req.traceId,
    })
  }),

  getProfitDistribution: asyncHandler(async (req, res) => {
    const batchId = parseProfitInput(
      profitDistributionIdSchema,
      req.params.batchId,
    ) as string
    const data = await profitDistributionService.get(
      associationIdFrom(req),
      batchId,
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),
}

export const creditSchemas = {
  createPolicySchema,
  updatePolicySchema,
  policyStatusSchema,
  evaluateEligibilitySchema,
  createApplicationSchema,
  updateApplicationSchema,
  requestDocumentsSchema,
  evaluateApplicationSchema,
  recommendationSchema,
  decisionSchema,
  committeeDecisionSchema,
  presidencyDecisionSchema,
  receiveWindowApplicationSchema,
  committeeReviewSchema,
  managementReviewSchema,
  registerApplicationDocumentSchema,
  uploadSignedDocumentSchema,
  createExtensionRequestSchema,
  reviewExtensionRequestSchema,
  listExtensionRequestsQuerySchema,
  disburseSchema,
  loanPaymentSchema,
  accrualSimulationSchema,
}
