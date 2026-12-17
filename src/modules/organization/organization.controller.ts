import type { Request } from 'express'
import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import { organizationService } from './organization.service'
import type {
  OrganizationSettingsInput,
  OrganizationUpdateInput,
} from './organization.schema'

function bodyOf<T>(req: Request): T {
  return req.body as T
}

export const organizationController = {
  getCurrent: asyncHandler(async (req, res) => {
    const data = await organizationService.getCurrent(associationIdFrom(req))

    res.status(200).json({ data, traceId: req.traceId })
  }),

  updateCurrent: asyncHandler(async (req, res) => {
    const data = await organizationService.updateCurrent(
      associationIdFrom(req),
      bodyOf<OrganizationUpdateInput>(req),
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  getSettings: asyncHandler(async (req, res) => {
    const data = await organizationService.getSettings(associationIdFrom(req))

    res.status(200).json({ data, traceId: req.traceId })
  }),

  updateSettings: asyncHandler(async (req, res) => {
    const data = await organizationService.updateSettings(
      associationIdFrom(req),
      bodyOf<OrganizationSettingsInput>(req),
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),
}
