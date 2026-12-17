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
  listObligationsQuerySchema,
  memberIdParamSchema,
  parseInput,
  receiptIdParamSchema,
  statementQuerySchema,
  type AccountMovementInput,
  type CreateContributionInput,
  type CreateSavingsWithdrawalInput,
  type CreateVoluntaryDepositInput,
  type CreateVoluntaryWithdrawalInput,
  type ReverseContributionInput,
} from './savings.schema'
import { accountMovementService } from './account-movement.service'
import { savingsService } from './savings.service'
import { treasuryService } from '../treasury/treasury.service'

function memberIdFrom(req: Request): string {
  return parseInput(memberIdParamSchema, req.params.memberId)
}

function receiptIdFrom(req: Request): string {
  return parseInput(receiptIdParamSchema, req.params.contributionId)
}

function userIdFrom(req: Request): string {
  if (!req.user) {
    throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
  }

  return req.user.sub
}

export const savingsController = {
  listObligations: asyncHandler(async (req, res) => {
    const query = parseInput(listObligationsQuerySchema, req.query)
    const associationId = associationIdFrom(req)
    const canSeeAll = hasAnyPermission(req.authz!, [
      'savings.collect',
      'members.manage',
      'treasury.read',
    ])
    const memberId = canSeeAll
      ? null
      : await findMemberIdForUser(userIdFrom(req), associationId)

    if (!canSeeAll && !memberId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'El usuario no tiene un socio vinculado para consultar obligaciones.',
      )
    }

    const result = await savingsService.listObligations(associationId, query, {
      memberId,
      canSeeAll,
    })

    res.status(200).json({
      data: result.data,
      meta: result.meta,
      summary: result.summary,
      traceId: req.traceId,
    })
  }),

  getMemberSavings: asyncHandler(async (req, res) => {
    const data = await savingsService.getMemberSavings(
      memberIdFrom(req),
      associationIdFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  getStatement: asyncHandler(async (req, res) => {
    const query = parseInput(statementQuerySchema, req.query)
    const result = await savingsService.getStatement(
      memberIdFrom(req),
      associationIdFrom(req),
      query,
    )

    res.status(200).json({
      data: result.data,
      meta: result.meta,
      summary: result.summary,
      traceId: req.traceId,
    })
  }),

  getReceipt: asyncHandler(async (req, res) => {
    const data = await savingsService.getReceipt(
      receiptIdFrom(req),
      associationIdFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  createAccountMovement: asyncHandler(async (req, res) => {
    const input = req.body as AccountMovementInput
    const result = await accountMovementService.create(
      associationIdFrom(req),
      input,
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )

    res
      .status(result.created ? 201 : 200)
      .json({
        data: result.receipt,
        accountType: result.accountType,
        direction: result.direction,
        valueDate: result.valueDate,
        withdrawal: result.withdrawal ?? null,
        traceId: req.traceId,
      })
  }),

  recordContribution: asyncHandler(async (req, res) => {
    const input = req.body as CreateContributionInput
    const result = await savingsService.recordContribution(
      associationIdFrom(req),
      input,
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )

    res
      .status(result.created ? 201 : 200)
      .json({ data: result.receipt, traceId: req.traceId })
  }),

  recordVoluntaryDeposit: asyncHandler(async (req, res) => {
    const input = req.body as CreateVoluntaryDepositInput
    const result = await savingsService.recordVoluntaryDeposit(
      associationIdFrom(req),
      input,
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )

    res
      .status(result.created ? 201 : 200)
      .json({ data: result.receipt, traceId: req.traceId })
  }),

  withdrawVoluntaryFund: asyncHandler(async (req, res) => {
    const input = req.body as CreateVoluntaryWithdrawalInput
    const result = await savingsService.withdrawVoluntaryFund(
      associationIdFrom(req),
      input,
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )

    res
      .status(result.created ? 201 : 200)
      .json({
        data: result.receipt,
        withdrawal: result.withdrawal,
        traceId: req.traceId,
      })
  }),

  listVoluntaryFund: asyncHandler(async (req, res) => {
    const data = await savingsService.listVoluntaryFund(associationIdFrom(req))

    res.status(200).json({
      data: data.data,
      policy: data.policy,
      summary: data.summary,
      traceId: req.traceId,
    })
  }),

  confirmContribution: asyncHandler(async (req, res) => {
    const data = await savingsService.confirmContribution(
      receiptIdFrom(req),
      associationIdFrom(req),
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  withdraw: asyncHandler(async (req, res) => {
    const input = req.body as CreateSavingsWithdrawalInput
    const result = await treasuryService.recordMovement(
      associationIdFrom(req),
      {
        fund: 'savings',
        type: 'withdrawal',
        amount: input.amount,
        description:
          input.note && input.note.trim().length >= 3
            ? input.note.trim()
            : 'Retiro de ahorros del socio',
        memberId: input.memberId,
        occurredAt: input.occurredAt,
        method: input.method,
        externalReference: input.externalReference,
        note: input.note,
        idempotencyKey: input.idempotencyKey,
      },
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )

    res
      .status(result.created ? 201 : 200)
      .json({ data: result.movement, traceId: req.traceId })
  }),

  reverseContribution: asyncHandler(async (req, res) => {
    const data = await savingsService.reverseContribution(
      receiptIdFrom(req),
      associationIdFrom(req),
      req.body as ReverseContributionInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),
}
