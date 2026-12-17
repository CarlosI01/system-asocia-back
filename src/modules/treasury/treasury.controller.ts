import type { Request } from 'express'
import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import {
  fundCodeParamSchema,
  fundMovementsQuerySchema,
  ledgerEntryIdParamSchema,
  ledgerQuerySchema,
  parseInput,
  treasurySummaryQuerySchema,
  type CreateTreasuryMovementInput,
} from './treasury.schema'
import { treasuryService } from './treasury.service'

function fundCodeFrom(req: Request): string {
  return parseInput(fundCodeParamSchema, req.params.fund)
}

function entryIdFrom(req: Request): string {
  return parseInput(ledgerEntryIdParamSchema, req.params.entryId)
}

export const treasuryController = {
  listFunds: asyncHandler(async (req, res) => {
    const result = await treasuryService.listFunds(associationIdFrom(req))

    res.status(200).json({
      data: result.data,
      totals: result.totals,
      traceId: req.traceId,
    })
  }),

  fundMovements: asyncHandler(async (req, res) => {
    const query = parseInput(fundMovementsQuerySchema, req.query)
    const result = await treasuryService.getFundMovements(
      associationIdFrom(req),
      fundCodeFrom(req),
      query,
    )

    res.status(200).json({
      data: result.data,
      fund: result.fund,
      meta: result.meta,
      summary: result.summary,
      traceId: req.traceId,
    })
  }),

  summary: asyncHandler(async (req, res) => {
    const query = parseInput(treasurySummaryQuerySchema, req.query)
    const data = await treasuryService.getTreasurySummary(associationIdFrom(req), query)

    res.status(200).json({ data, traceId: req.traceId })
  }),

  createMovement: asyncHandler(async (req, res) => {
    const result = await treasuryService.recordMovement(
      associationIdFrom(req),
      req.body as CreateTreasuryMovementInput,
      auditContextFrom(req),
      req.header('Idempotency-Key')?.trim() || null,
    )

    res
      .status(result.created ? 201 : 200)
      .json({ data: result.movement, traceId: req.traceId })
  }),

  listLedger: asyncHandler(async (req, res) => {
    const query = parseInput(ledgerQuerySchema, req.query)
    const result = await treasuryService.listLedger(associationIdFrom(req), query)

    res.status(200).json({
      data: result.data,
      meta: result.meta,
      summary: result.summary,
      traceId: req.traceId,
    })
  }),

  getLedgerEntry: asyncHandler(async (req, res) => {
    const data = await treasuryService.getLedgerEntry(
      associationIdFrom(req),
      entryIdFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),
}
