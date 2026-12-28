import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { dashboardService } from './dashboard.service'

export const dashboardController = {
  summary: asyncHandler(async (req, res) => {
    const period = typeof req.query.period === 'string' ? req.query.period : undefined
    const data = await dashboardService.summary(associationIdFrom(req), period)

    res.status(200).json({ data, traceId: req.traceId })
  }),

  inicio: asyncHandler(async (req, res) => {
    const data = await dashboardService.getDashboardSummary(associationIdFrom(req))

    res.status(200).json({ data, traceId: req.traceId })
  }),
}
