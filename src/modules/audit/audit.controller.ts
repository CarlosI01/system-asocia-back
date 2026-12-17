import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import {
  auditEventsQuerySchema,
  parseAuditInput,
} from './audit.query.schema'
import { auditQueryService } from './audit.query.service'

export const auditController = {
  listEvents: asyncHandler(async (req, res) => {
    const query = parseAuditInput(auditEventsQuerySchema, req.query)
    const result = await auditQueryService.list(associationIdFrom(req), query)

    res.status(200).json({
      data: result.data,
      meta: result.meta,
      traceId: req.traceId,
    })
  }),
}
