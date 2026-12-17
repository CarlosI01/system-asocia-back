import { Router, type NextFunction, type Request, type Response } from 'express'
import multer from 'multer'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requireAnyPermission, requirePermission } from '../../middlewares/requirePermission'
import { validateBody } from '../../middlewares/validateBody'
import { AppError } from '../../utils/AppError'
import { secretariatController } from './secretariat.controller'
import {
  createSecretariatMeetingSchema,
  exonerateSecretariatFineSchema,
  paySecretariatFineSchema,
  secretariatAttendanceBulkSchema,
  updateSecretariatMeetingSchema,
} from './secretariat.schema'

export const secretariatRouter = Router()

const SECRETARIAT_READ = [
  'members.read',
  'members.manage',
  'governance.read',
  'governance.manage',
  'meetings.create',
  'attendance.record',
  'fines.read',
  'fines.review',
  'fines.approve',
  'fines.collect',
] as const

const SECRETARIAT_MEETING_MANAGE = ['meetings.create', 'governance.manage'] as const

const SECRETARIAT_UPLOAD = [
  'meetings.create',
  'governance.manage',
  'attendance.record',
  'fines.review',
  'fines.approve',
  'fines.collect',
] as const

const MAX_SECRETARIAT_FILE_BYTES = 5 * 1024 * 1024

const secretariatUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_SECRETARIAT_FILE_BYTES,
    files: 1,
    fields: 5,
  },
  fileFilter: (_req, file, callback) => {
    const mime = file.mimetype.toLowerCase()
    if (!['application/pdf', 'image/jpeg', 'image/jpg', 'image/png'].includes(mime)) {
      callback(
        new AppError(
          422,
          'INVALID_FILE_TYPE',
          'Solo se permiten archivos PDF o imágenes JPG/PNG como comprobante o justificativo.',
          [
            {
              field: 'file',
              message: 'El archivo debe ser PDF, JPG o PNG.',
            },
          ],
        ),
      )
      return
    }
    callback(null, true)
  },
})

function uploadSecretariatFile(req: Request, res: Response, next: NextFunction): void {
  secretariatUpload.single('file')(req, res, (error: unknown) => {
    if (error) {
      next(error)
      return
    }
    if (!req.file) {
      next(
        new AppError(422, 'FILE_REQUIRED', 'Selecciona un archivo PDF o imagen.', [
          { field: 'file', message: 'El campo multipart `file` es obligatorio.' },
        ]),
      )
      return
    }
    next()
  })
}

/**
 * @openapi
 * /api/v1/secretariat/members:
 *   get:
 *     tags: [Secretariat]
 *     summary: Lista socios activos para Secretaría
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Socios activos }
 */
secretariatRouter.get(
  '/members',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_READ),
  secretariatController.listActiveMembers,
)

/**
 * @openapi
 * /api/v1/secretariat/members/{memberId}/certificate:
 *   get:
 *     tags: [Secretariat]
 *     summary: Datos del Certificado de Socio Activo
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: memberId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Certificado listo para imprimir }
 *       409: { description: El socio no está activo }
 */
secretariatRouter.get(
  '/members/:memberId/certificate',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_READ),
  secretariatController.getMemberCertificate,
)

// ------------------------------- Reuniones --------------------------------

/**
 * @openapi
 * /api/v1/secretariat/meetings:
 *   get:
 *     tags: [Secretariat]
 *     summary: Lista reuniones y asambleas con su multa aplicable y resumen de asistencia
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Reuniones de la organización }
 *   post:
 *     tags: [Secretariat]
 *     summary: Crea una reunión en estado Programada
 *     description: |
 *       Requiere `meetings.create` o `governance.manage`. Si no se envía
 *       `montoMulta`, se precarga el valor de Configuración -> Parámetros de la Caja.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Reunión creada }
 *       422: { description: Datos inválidos }
 */
secretariatRouter.get(
  '/meetings',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_READ),
  secretariatController.listMeetings,
)

secretariatRouter.post(
  '/meetings',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_MEETING_MANAGE),
  validateBody(createSecretariatMeetingSchema),
  secretariatController.createMeeting,
)

secretariatRouter.get(
  '/meetings/:meetingId',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_READ),
  secretariatController.getMeeting,
)

secretariatRouter.patch(
  '/meetings/:meetingId',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_MEETING_MANAGE),
  validateBody(updateSecretariatMeetingSchema),
  secretariatController.updateMeeting,
)

/**
 * @openapi
 * /api/v1/secretariat/meetings/{meetingId}/close:
 *   post:
 *     tags: [Secretariat]
 *     summary: Cierra una reunión (estado Cerrada)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Reunión cerrada }
 *       409: { description: Reunión cancelada }
 */
secretariatRouter.post(
  '/meetings/:meetingId/close',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_MEETING_MANAGE),
  secretariatController.closeMeeting,
)

/**
 * @openapi
 * /api/v1/secretariat/meetings/{meetingId}/attendance-sheet:
 *   get:
 *     tags: [Secretariat]
 *     summary: Hoja de asistencia imprimible con socios activos
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Hoja de asistencia }
 */
secretariatRouter.get(
  '/meetings/:meetingId/attendance-sheet',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_READ),
  secretariatController.getAttendanceSheet,
)

secretariatRouter.get(
  '/meetings/:meetingId/attendance',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_READ),
  secretariatController.getAttendance,
)

/**
 * @openapi
 * /api/v1/secretariat/meetings/{meetingId}/attendance:
 *   put:
 *     tags: [Secretariat]
 *     summary: Registra asistencia con 4 estados
 *     description: |
 *       Estados: `present` (Asistió), `present_substitute` (Sustituto, exige
 *       socio activo distinto), `justified` (Justificado, exige motivo y admite
 *       archivo) y `unjustified_absent` (Falta injustificada, genera multa
 *       pendiente por el monto de la reunión o el configurado en la Caja).
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: meetingId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Asistencia registrada }
 *       409: { description: Reunión cancelada }
 *       422: { description: Datos inválidos }
 */
secretariatRouter.put(
  '/meetings/:meetingId/attendance',
  authenticateJwt,
  requirePermission('attendance.record'),
  validateBody(secretariatAttendanceBulkSchema),
  secretariatController.recordAttendance,
)

// --------------------------------- Multas ---------------------------------

/**
 * @openapi
 * /api/v1/secretariat/fines:
 *   get:
 *     tags: [Secretariat]
 *     summary: Lista multas con filtros por socio, reunión y estado
 *     description: |
 *       `estado` acepta `PENDIENTE`, `PAGADA`, `EXONERADA` o `TODAS`.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Multas de la organización }
 */
secretariatRouter.get(
  '/fines',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_READ),
  secretariatController.listFines,
)

/**
 * @openapi
 * /api/v1/secretariat/fines/{fineId}/pay:
 *   post:
 *     tags: [Secretariat]
 *     summary: Registra el pago de una multa
 *     description: |
 *       Guarda fecha de pago, método, comprobante y archivo opcional. Usa el
 *       flujo contable del fondo `fine` (recibo + asiento + idempotencia).
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Multa pagada }
 *       409: { description: Multa ya pagada o exonerada }
 */
secretariatRouter.post(
  '/fines/:fineId/pay',
  authenticateJwt,
  requireAnyPermission('fines.collect', 'fines.review', 'governance.manage'),
  validateBody(paySecretariatFineSchema),
  secretariatController.payFine,
)

/**
 * @openapi
 * /api/v1/secretariat/fines/{fineId}/exonerate:
 *   post:
 *     tags: [Secretariat]
 *     summary: Justifica o exonera una multa después de la reunión
 *     description: |
 *       Cambia el estado de asistencia del socio a `justified`, anula la multa
 *       pendiente (`waived`) y guarda el motivo y archivo opcional.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Multa exonerada y asistencia justificada }
 *       409: { description: Multa pagada }
 */
secretariatRouter.post(
  '/fines/:fineId/exonerate',
  authenticateJwt,
  requireAnyPermission('fines.approve', 'fines.review', 'governance.manage', 'attendance.record'),
  validateBody(exonerateSecretariatFineSchema),
  secretariatController.exonerateFine,
)

// ---------------------------- Archivos adjuntos ----------------------------

/**
 * @openapi
 * /api/v1/secretariat/files:
 *   post:
 *     tags: [Secretariat]
 *     summary: Sube un justificativo o comprobante de pago (PDF/JPG/PNG, máx. 5 MB)
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Archivo almacenado }
 *       413: { description: Archivo demasiado grande }
 *       422: { description: Tipo de archivo inválido }
 */
secretariatRouter.post(
  '/files',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_UPLOAD),
  uploadSecretariatFile,
  secretariatController.uploadFile,
)

secretariatRouter.get(
  '/files/:fileId',
  authenticateJwt,
  requireAnyPermission(...SECRETARIAT_READ),
  secretariatController.downloadFile,
)
