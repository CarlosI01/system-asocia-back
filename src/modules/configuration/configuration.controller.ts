import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import { parseInput, updateConfigurationSchema } from './configuration.schema'
import { configurationService } from './configuration.service'

export const configurationController = {
  get: asyncHandler(async (req, res) => {
    const data = await configurationService.get(associationIdFrom(req))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  update: asyncHandler(async (req, res) => {
    const input = parseInput(updateConfigurationSchema, req.body)
    const data = await configurationService.update(
      associationIdFrom(req),
      input,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),
}
