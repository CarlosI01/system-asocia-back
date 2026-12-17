import type { Request } from 'express'
import { AppError } from '../../utils/AppError'
import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import { rolesService } from './roles.service'
import type { SetMemberRolesInput } from './roles.schema'

function memberIdFrom(req: Request): string {
  const memberId = req.params.memberId

  if (!memberId) {
    throw new AppError(400, 'MEMBER_ID_REQUIRED', 'Debe indicar el identificador del socio.')
  }

  return memberId
}

export const rolesController = {
  list: asyncHandler(async (req, res) => {
    const data = await rolesService.listRoles(associationIdFrom(req))

    res.status(200).json({ data, traceId: req.traceId })
  }),

  listPermissions: asyncHandler(async (req, res) => {
    const data = await rolesService.listPermissions()

    res.status(200).json({ data, traceId: req.traceId })
  }),

  getMemberRoles: asyncHandler(async (req, res) => {
    const data = await rolesService.getMemberRoles(
      memberIdFrom(req),
      associationIdFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  setMemberRoles: asyncHandler(async (req, res) => {
    const data = await rolesService.setMemberRoles(
      memberIdFrom(req),
      associationIdFrom(req),
      req.body as SetMemberRolesInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),
}
