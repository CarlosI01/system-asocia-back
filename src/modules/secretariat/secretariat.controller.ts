import type { Request } from 'express'
import type { z } from 'zod'
import { AppError } from '../../utils/AppError'
import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import {
  createSecretariatMeetingSchema,
  exonerateSecretariatFineSchema,
  fileIdParamSchema,
  fineIdParamSchema,
  meetingIdParamSchema,
  memberIdParamSchema,
  parseSecretariatInput,
  paySecretariatFineSchema,
  secretariatAttendanceBulkSchema,
  secretariatFinesQuerySchema,
  updateSecretariatMeetingSchema,
} from './secretariat.schema'
import { secretariatService } from './secretariat.service'

function param<T extends z.ZodTypeAny>(req: Request, name: string, schema: T): z.infer<T> {
  return parseSecretariatInput(schema, req.params[name]) as z.infer<T>
}

export const secretariatController = {
  listActiveMembers: asyncHandler(async (req, res) => {
    const search = typeof req.query.search === 'string' ? req.query.search : undefined
    const includeInactive =
      req.query.includeInactive === '1' || req.query.includeInactive === 'true'
    const data = await secretariatService.listActiveMembers(
      associationIdFrom(req),
      search,
      includeInactive,
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  getMemberCertificate: asyncHandler(async (req, res) => {
    const data = await secretariatService.getMemberCertificate(
      associationIdFrom(req),
      param(req, 'memberId', memberIdParamSchema),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  listMeetings: asyncHandler(async (req, res) => {
    const data = await secretariatService.listMeetings(associationIdFrom(req))
    res.status(200).json({ data, traceId: req.traceId })
  }),

  getMeeting: asyncHandler(async (req, res) => {
    const data = await secretariatService.getMeeting(
      associationIdFrom(req),
      param(req, 'meetingId', meetingIdParamSchema),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  createMeeting: asyncHandler(async (req, res) => {
    const input = parseSecretariatInput(createSecretariatMeetingSchema, req.body)
    const data = await secretariatService.createMeeting(
      associationIdFrom(req),
      input,
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  updateMeeting: asyncHandler(async (req, res) => {
    const input = parseSecretariatInput(updateSecretariatMeetingSchema, req.body)
    const data = await secretariatService.updateMeeting(
      associationIdFrom(req),
      param(req, 'meetingId', meetingIdParamSchema),
      input,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  closeMeeting: asyncHandler(async (req, res) => {
    const data = await secretariatService.closeMeeting(
      associationIdFrom(req),
      param(req, 'meetingId', meetingIdParamSchema),
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  getAttendanceSheet: asyncHandler(async (req, res) => {
    const data = await secretariatService.getAttendanceSheet(
      associationIdFrom(req),
      param(req, 'meetingId', meetingIdParamSchema),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  getAttendance: asyncHandler(async (req, res) => {
    const data = await secretariatService.getAttendance(
      associationIdFrom(req),
      param(req, 'meetingId', meetingIdParamSchema),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  recordAttendance: asyncHandler(async (req, res) => {
    const input = parseSecretariatInput(secretariatAttendanceBulkSchema, req.body)
    if (!req.user) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }
    const data = await secretariatService.recordAttendance(
      associationIdFrom(req),
      param(req, 'meetingId', meetingIdParamSchema),
      input,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  listFines: asyncHandler(async (req, res) => {
    const query = parseSecretariatInput(secretariatFinesQuerySchema, req.query)
    const data = await secretariatService.listFines(associationIdFrom(req), query)
    res.status(200).json({ data, traceId: req.traceId })
  }),

  payFine: asyncHandler(async (req, res) => {
    const input = parseSecretariatInput(paySecretariatFineSchema, req.body)
    const idempotencyKey = req.header('Idempotency-Key')?.trim() || null
    const data = await secretariatService.payFine(
      associationIdFrom(req),
      param(req, 'fineId', fineIdParamSchema),
      input,
      auditContextFrom(req),
      idempotencyKey,
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  exonerateFine: asyncHandler(async (req, res) => {
    const input = parseSecretariatInput(exonerateSecretariatFineSchema, req.body)
    const data = await secretariatService.exonerateFine(
      associationIdFrom(req),
      param(req, 'fineId', fineIdParamSchema),
      input,
      auditContextFrom(req),
    )
    res.status(200).json({ data, traceId: req.traceId })
  }),

  uploadFile: asyncHandler(async (req, res) => {
    if (!req.user) {
      throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
    }
    const file = req.file
    if (!file) {
      throw new AppError(422, 'FILE_REQUIRED', 'Selecciona un archivo PDF o imagen.')
    }
    const data = await secretariatService.uploadFile(
      associationIdFrom(req),
      {
        buffer: file.buffer,
        originalName: file.originalname,
        contentType: file.mimetype,
        size: file.size,
      },
      auditContextFrom(req),
    )
    res.status(201).json({ data, traceId: req.traceId })
  }),

  downloadFile: asyncHandler(async (req, res) => {
    const file = await secretariatService.getFile(
      associationIdFrom(req),
      param(req, 'fileId', fileIdParamSchema),
    )
    const inline =
      req.query.inline === '1' ||
      req.query.inline === 'true' ||
      req.query.disposition === 'inline'

    res.setHeader('Content-Type', file.contentType)
    res.setHeader('Content-Length', String(file.buffer.length))
    res.setHeader(
      'Content-Disposition',
      `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    )
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.status(200).send(file.buffer)
  }),
}
