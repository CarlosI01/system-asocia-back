import type { Request } from 'express'
import { AppError } from '../../utils/AppError'
import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import { auditContextFrom } from '../audit/audit.context'
import {
  documentIdParamSchema,
  listMembersQuerySchema,
  memberIdParamSchema,
  parseInput,
  uploadMemberDocumentSchema,
  type ChangeMemberStatusInput,
  type CreateMemberInput,
  type UpdateMemberInput,
  type UploadMemberDocumentInput,
} from './members.schema'
import { initialContributionConfig } from './initial-contribution'
import { configurationService } from '../configuration/configuration.service'
import { membersService } from './members.service'

function memberIdFrom(req: Request): string {
  const result = memberIdParamSchema.safeParse(req.params.memberId)

  if (!result.success) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Los datos enviados no son válidos.', [
      {
        field: 'memberId',
        message: result.error.issues[0]?.message ?? 'Identificador de socio inválido.',
      },
    ])
  }

  return result.data
}

function userIdFrom(req: Request): string {
  if (!req.user) {
    throw new AppError(401, 'AUTH_TOKEN_REQUIRED', 'No hay un usuario autenticado.')
  }

  return req.user.sub
}

function documentIdFrom(req: Request): string {
  const result = documentIdParamSchema.safeParse(req.params.documentId)

  if (!result.success) {
    throw new AppError(422, 'VALIDATION_ERROR', 'El identificador del documento no es válido.', [
      {
        field: 'documentId',
        message: result.error.issues[0]?.message ?? 'Identificador de documento inválido.',
      },
    ])
  }

  return result.data
}

export const membersController = {
  list: asyncHandler(async (req, res) => {
    const query = parseInput(listMembersQuerySchema, req.query)
    const result = await membersService.list(associationIdFrom(req), query)

    res.status(200).json({
      data: result.data,
      meta: result.meta,
      traceId: req.traceId,
    })
  }),

  initialContributionConfig: asyncHandler(async (req, res) => {
    const configuration = await configurationService.get(associationIdFrom(req))
    res.status(200).json({
      data: initialContributionConfig(configuration.montoAportacionInicial),
      traceId: req.traceId,
    })
  }),

  me: asyncHandler(async (req, res) => {
    const data = await membersService.getDetailForUser(
      userIdFrom(req),
      associationIdFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  get: asyncHandler(async (req, res) => {
    const data = await membersService.getDetail(
      memberIdFrom(req),
      associationIdFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  savingsHistory: asyncHandler(async (req, res) => {
    const data = await membersService.getSavingsHistory(
      memberIdFrom(req),
      associationIdFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  create: asyncHandler(async (req, res) => {
    const data = await membersService.create(
      associationIdFrom(req),
      req.body as CreateMemberInput,
      auditContextFrom(req),
    )

    res.status(201).json({ data, traceId: req.traceId })
  }),

  update: asyncHandler(async (req, res) => {
    const data = await membersService.update(
      memberIdFrom(req),
      associationIdFrom(req),
      req.body as UpdateMemberInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  changeStatus: asyncHandler(async (req, res) => {
    const data = await membersService.changeStatus(
      memberIdFrom(req),
      associationIdFrom(req),
      req.body as ChangeMemberStatusInput,
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  resetAccess: asyncHandler(async (req, res) => {
    const data = await membersService.resetPortalAccess(
      memberIdFrom(req),
      associationIdFrom(req),
      auditContextFrom(req),
    )

    res.status(200).json({ data, traceId: req.traceId })
  }),

  uploadDocument: asyncHandler(async (req, res) => {
    const input = parseInput(uploadMemberDocumentSchema, req.body) as UploadMemberDocumentInput
    const data = await membersService.uploadDocument(
      memberIdFrom(req),
      associationIdFrom(req),
      input,
      auditContextFrom(req),
    )

    res.status(201).json({ data, traceId: req.traceId })
  }),

  downloadDocument: asyncHandler(async (req, res) => {
    const file = await membersService.downloadDocument(
      memberIdFrom(req),
      documentIdFrom(req),
      associationIdFrom(req),
    )

    res.setHeader('Content-Type', file.contentType)
    res.setHeader('Content-Length', String(file.buffer.length))
    res.setHeader(
      'Content-Disposition',
      `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    )
    res.status(200).send(file.buffer)
  }),

  uploadCedulaPdf: asyncHandler(async (req, res) => {
    const file = req.file

    if (!file) {
      throw new AppError(422, 'FILE_REQUIRED', 'Selecciona el archivo PDF de la cédula de identidad.', [
        { field: 'file', message: 'El campo multipart `file` es obligatorio.' },
      ])
    }

    const data = await membersService.uploadCedulaPdf(
      memberIdFrom(req),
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

  uploadPlanillaLuz: asyncHandler(async (req, res) => {
    const file = req.file

    if (!file) {
      throw new AppError(
        422,
        'FILE_REQUIRED',
        'Selecciona el archivo PDF o imagen de la planilla de luz.',
        [{ field: 'file', message: 'El campo multipart `file` es obligatorio.' }],
      )
    }

    const data = await membersService.uploadPlanillaLuz(
      memberIdFrom(req),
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

  downloadCedulaPdf: asyncHandler(async (req, res) => {
    const file = await membersService.getCedulaPdf(
      memberIdFrom(req),
      associationIdFrom(req),
    )
    const inline =
      req.query.inline === '1' ||
      req.query.inline === 'true' ||
      req.query.disposition === 'inline'

    res.setHeader('Content-Type', 'application/pdf')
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
