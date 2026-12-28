import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import { adminExpenseService } from './admin-expenses.service'
import type { CreateAdminExpenseInput } from './admin-expenses.schema'

export const adminExpensesController = {
  list: asyncHandler(async (req, res) => {
    const result = await adminExpenseService.list(associationIdFrom(req))
    res.status(200).json({
      data: result.data,
      summary: result.summary,
      traceId: req.traceId,
    })
  }),

  create: asyncHandler(async (req, res) => {
    const result = await adminExpenseService.createExpense(
      associationIdFrom(req),
      req.body as CreateAdminExpenseInput,
      auditContextFrom(req),
    )
    res.status(201).json({
      data: result.movement,
      summary: result.summary,
      traceId: req.traceId,
    })
  }),
}
