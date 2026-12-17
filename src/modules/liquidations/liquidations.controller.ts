import type { Request } from 'express'
import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import {
  executeLiquidationSchema,
  liquidationIdSchema,
  liquidationMemberIdSchema,
  listLiquidationsQuerySchema,
  parseLiquidationInput,
} from './liquidations.schema'
import { liquidationService } from './liquidation.service'

function param(req: Request, name: string, schema: typeof liquidationMemberIdSchema): string {
  return parseLiquidationInput(schema, req.params[name])
}

export const liquidationsController = {
  list: asyncHandler(async (req, res) => {
    const query = parseLiquidationInput(listLiquidationsQuerySchema, req.query)
    const result = await liquidationService.list(associationIdFrom(req), query)
    res.status(200).json({ data: result.data, meta: result.meta, traceId: req.traceId })
  }),

  preview: asyncHandler(async (req, res) => {
    const data = await liquidationService.preview(
      associationIdFrom(req),
      param(req, 'memberId', liquidationMemberIdSchema),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  execute: asyncHandler(async (req, res) => {
    const input = parseLiquidationInput(executeLiquidationSchema, req.body)
    const data = await liquidationService.execute(
      associationIdFrom(req),
      param(req, 'memberId', liquidationMemberIdSchema),
      input,
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  get: asyncHandler(async (req, res) => {
    const data = await liquidationService.get(
      associationIdFrom(req),
      param(req, 'liquidationId', liquidationIdSchema),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),
}
