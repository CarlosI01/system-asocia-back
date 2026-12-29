import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { AppError } from '../../utils/AppError'
import { auditContextFrom } from '../audit/audit.context'
import {
  createCommitteeMemberSchema,
  parseInput,
  updateCommitteeMemberSchema,
  updateConfigurationSchema,
} from './configuration.schema'
import { configurationService } from './configuration.service'

function parseMemberIndex(value: string): number {
  if (!/^\d+$/.test(value)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'El índice del integrante no es válido.', [
      { field: 'index', message: 'El índice del integrante debe ser un número entero.' },
    ])
  }
  return Number(value)
}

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

  listCommitteeMembers: asyncHandler(async (req, res) => {
    const data = await configurationService.get(associationIdFrom(req))
    res.status(200).json({ data: data.comiteIntegrantes, traceId: req.traceId })
  }),

  createCommitteeMember: asyncHandler(async (req, res) => {
    const input = parseInput(createCommitteeMemberSchema, req.body)
    const data = await configurationService.createCommitteeMember(
      associationIdFrom(req),
      input,
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  updateCommitteeMember: asyncHandler(async (req, res) => {
    const index = parseMemberIndex(String(req.params.index ?? ''))
    const input = parseInput(updateCommitteeMemberSchema, req.body)
    const data = await configurationService.updateCommitteeMember(
      associationIdFrom(req),
      index,
      input,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  deleteCommitteeMember: asyncHandler(async (req, res) => {
    const index = parseMemberIndex(String(req.params.index ?? ''))
    const reason =
      typeof req.query.reason === 'string' && req.query.reason.trim()
        ? req.query.reason.trim().slice(0, 500)
        : undefined
    const data = await configurationService.deleteCommitteeMember(
      associationIdFrom(req),
      index,
      auditContextFrom(req),
      reason,
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),
}
