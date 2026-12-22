import { Router, type NextFunction, type Request, type Response } from 'express'
import multer from 'multer'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requireAnyPermission, requirePermission } from '../../middlewares/requirePermission'
import { requireSelfOrPermission } from '../../middlewares/requireSelfOrPermission'
import { validateBody } from '../../middlewares/validateBody'
import { AppError } from '../../utils/AppError'
import { membersController } from './members.controller'
import {
  changeMemberStatusSchema,
  createMemberSchema,
  updateMemberSchema,
  uploadMemberDocumentSchema,
} from './members.schema'

export const membersRouter = Router()

const MAX_CEDULA_PDF_BYTES = 5 * 1024 * 1024
const MAX_PLANILLA_LUZ_BYTES = 5 * 1024 * 1024

const PLANILLA_LUZ_MIME_EXTENSIONS: Record<string, readonly string[]> = {
  'application/pdf': ['.pdf'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
}

const planillaLuzUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PLANILLA_LUZ_BYTES,
    files: 1,
    fields: 5,
  },
  fileFilter: (_req, file, callback) => {
    const contentType = (file.mimetype ?? '').toLowerCase()
    const allowedExtensions = PLANILLA_LUZ_MIME_EXTENSIONS[contentType]
    const lowerName = (file.originalname ?? '').toLowerCase()

    if (
      !allowedExtensions ||
      !allowedExtensions.some((extension) => lowerName.endsWith(extension))
    ) {
      callback(
        new AppError(
          422,
          'INVALID_DOCUMENT_TYPE',
          'La planilla de luz debe ser un archivo PDF o una imagen (JPG, PNG o WEBP).',
          [
            {
              field: 'file',
              message: 'Formatos permitidos: PDF, JPG, JPEG, PNG o WEBP.',
            },
          ],
        ),
      )
      return
    }

    callback(null, true)
  },
})

/**
 * Middleware multipart/form-data para la planilla de luz. Acepta PDF o imagen
 * en el campo `file` (también `planilla` o `archivo` por compatibilidad).
 */
function uploadPlanillaLuzMiddleware(req: Request, res: Response, next: NextFunction): void {
  planillaLuzUpload.any()(req, res, (error: unknown) => {
    if (error) {
      next(error)
      return
    }

    const files = (req.files as Express.Multer.File[] | undefined) ?? []
    const file =
      files.find((item) => item.fieldname === 'file') ??
      files.find((item) => item.fieldname === 'planilla' || item.fieldname === 'archivo') ??
      files[0]

    if (!file) {
      next(
        new AppError(
          422,
          'FILE_REQUIRED',
          'Selecciona el archivo PDF o imagen de la planilla de luz.',
          [{ field: 'file', message: 'El campo multipart `file` es obligatorio.' }],
        ),
      )
      return
    }

    if (file.size > MAX_PLANILLA_LUZ_BYTES) {
      next(new AppError(413, 'FILE_TOO_LARGE', 'La planilla de luz no puede superar los 5 MB.'))
      return
    }

    req.file = file
    next()
  })
}

const cedulaUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_CEDULA_PDF_BYTES,
    files: 1,
    fields: 5,
  },
  fileFilter: (_req, file, callback) => {
    const isPdfMime = file.mimetype.toLowerCase() === 'application/pdf'
    const isPdfExtension = file.originalname.toLowerCase().endsWith('.pdf')

    if (!isPdfMime || !isPdfExtension) {
      callback(
        new AppError(
          422,
          'INVALID_DOCUMENT_TYPE',
          'Solo se permite subir la cédula de identidad en formato PDF (application/pdf).',
          [
            {
              field: 'file',
              message: 'El archivo debe ser un PDF con extensión .pdf y tipo application/pdf.',
            },
          ],
        ),
      )
      return
    }

    callback(null, true)
  },
})

/**
 * Middleware multipart/form-data para el PDF de la cédula. Traduce los errores
 * de Multer a errores de dominio en español y recibe el archivo en el campo
 * `file` (también acepta `cedula` o `pdf` por compatibilidad).
 */
function uploadCedulaPdfMiddleware(req: Request, res: Response, next: NextFunction): void {
  cedulaUpload.any()(req, res, (error: unknown) => {
    if (error) {
      next(error)
      return
    }

    const files = (req.files as Express.Multer.File[] | undefined) ?? []
    const file =
      files.find((item) => item.fieldname === 'file') ??
      files.find((item) => item.fieldname === 'cedula' || item.fieldname === 'pdf') ??
      files[0]

    if (!file) {
      next(
        new AppError(422, 'FILE_REQUIRED', 'Selecciona el archivo PDF de la cédula de identidad.', [
          { field: 'file', message: 'El campo multipart `file` es obligatorio.' },
        ]),
      )
      return
    }

    if (file.size > MAX_CEDULA_PDF_BYTES) {
      next(new AppError(413, 'FILE_TOO_LARGE', 'El PDF de la cédula no puede superar los 5 MB.'))
      return
    }

    req.file = file
    next()
  })
}

/**
 * @openapi
 * /api/v1/members:
 *   get:
 *     tags: [Members]
 *     summary: Listado paginado del padrón de socios
 *     description: |
 *       Requiere `members.manage`. Permite filtrar por estado de membresía y
 *       buscar por nombre, código de socio, identificación o contacto (correo
 *       y teléfono mediante HMAC). El listado incluye el correo y teléfono
 *       primarios descifrados para perfiles autorizados.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [active, warning, suspended, withdrawn, deceased] }
 *       - in: query
 *         name: search
 *         description: Nombre, código AS-###, identificación, correo o teléfono.
 *         schema: { type: string, maxLength: 160 }
 *       - in: query
 *         name: sort
 *         schema:
 *           type: string
 *           enum: [joinedOn:asc, joinedOn:desc, name:asc, name:desc, memberCode:asc, memberCode:desc, status:asc, status:desc, createdAt:asc, createdAt:desc]
 *           default: joinedOn:desc
 *     responses:
 *       200:
 *         description: Socios y metadatos de paginación
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 *       422:
 *         description: Parámetros de consulta inválidos (`VALIDATION_ERROR`)
 *   post:
 *     tags: [Members]
 *     summary: Alta de socio
 *     description: |
 *       Requiere `members.manage`. Crea o vincula una persona, guarda los
 *       contactos y la identificación cifrados con AES-256-GCM (y HMAC para
 *       búsquedas), genera un código `AS-###` único, registra el estado inicial
 *       y crea el primer evento en `core.member_status_events`.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               personId: { type: string, format: uuid, description: Vincula una persona existente sin membresías. }
 *               name: { type: string, example: María Fernanda López }
 *               givenNames: { type: string, example: María Fernanda }
 *               familyNames: { type: string, example: López }
 *               email: { type: string, format: email }
 *               phone: { type: string, example: '+593 99 123 4567' }
 *               address: { type: string }
 *               identityType: { type: string, example: cedula }
 *               identityNumber: { type: string, example: '0923456789' }
 *               birthDate: { type: string, format: date }
 *               joinedOn: { type: string, format: date }
 *               status: { type: string, enum: [active, warning, suspended, withdrawn, deceased], default: active }
 *               contacts:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [kind, value]
 *                   properties:
 *                     kind: { type: string, enum: [email, phone, mobile, address, other] }
 *                     value: { type: string }
 *                     isPrimary: { type: boolean }
 *               reason: { type: string, maxLength: 180 }
 *               note: { type: string, maxLength: 2000 }
 *     responses:
 *       201:
 *         description: Ficha completa del socio creado
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 *       409:
 *         description: Identificación, correo, persona o código duplicado
 *       422:
 *         description: Datos inválidos (`VALIDATION_ERROR`)
 */
membersRouter.get(
  '/',
  authenticateJwt,
  requireAnyPermission('members.manage', 'members.read'),
  membersController.list,
)

membersRouter.post(
  '/',
  authenticateJwt,
  requirePermission('members.manage'),
  validateBody(createMemberSchema),
  membersController.create,
)

/**
 * @openapi
 * /api/v1/members/initial-contribution-config:
 *   get:
 *     tags: [Members]
 *     summary: Valores configurables de la Aportación Inicial del socio
 *     description: |
 *       Devuelve el monto total configurado en la Configuración institucional,
 *       la porción del Seguro de Desgravamen y el neto a acreditación como
 *       Aportación Inicial. El formulario de alta solo los muestra en modo
 *       lectura y el backend usa el monto configurado al registrar el alta.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200: { description: Desglose fijo de la Aportación Inicial }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Permiso insuficiente (`FORBIDDEN`) }
 */
membersRouter.get(
  '/initial-contribution-config',
  authenticateJwt,
  requireAnyPermission('members.manage', 'members.read'),
  membersController.initialContributionConfig,
)

/**
 * @openapi
 * /api/v1/members/me:
 *   get:
 *     tags: [Members]
 *     summary: Ficha del socio vinculado al usuario autenticado
 *     description: |
 *       Atajo a la ficha propia. Requiere `member.own` o `members.manage`.
 *       Resuelve el socio con `auth.users.person_id` → `core.members.person_id`.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Ficha completa con contactos descifrados e historial de estados
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 *       404:
 *         description: El usuario no tiene un socio vinculado
 */
membersRouter.get(
  '/me',
  authenticateJwt,
  requireAnyPermission('member.own', 'members.manage', 'members.read'),
  membersController.me,
)

/**
 * @openapi
 * /api/v1/members/{memberId}:
 *   get:
 *     tags: [Members]
 *     summary: Detalle de un socio
 *     description: |
 *       Requiere `members.manage` o acceso al propio socio. Devuelve datos de
 *       persona, contactos descifrados, resumen de membresía, situación
 *       financiera (ahorro, crédito y seguro), documentos e historial de estados.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: memberId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Ficha del socio
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: El socio no es el propio y no tiene `members.manage`
 *       404:
 *         description: Socio inexistente en la organización
 *       422:
 *         description: Identificador inválido (`VALIDATION_ERROR`)
 *   patch:
 *     tags: [Members]
 *     summary: Actualizar datos del socio y de su persona
 *     description: |
 *       Requiere `members.manage`. Actualiza nombre, nacimiento, identificación
 *       cifrada y contactos cifrados. No permite modificar saldos ni contadores.
 *       Si se envía `status`, lo valida contra el enum real de `core.members` y
 *       las transiciones permitidas; cuando cambia, actualiza `status_since` y
 *       `ended_on`, agrega un evento en `core.member_status_events` (sin borrar
 *       el historial) y audita `member.status_changed`. Acepta `version` para
 *       control de concurrencia optimista.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: memberId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string }
 *               givenNames: { type: string }
 *               familyNames: { type: string }
 *               birthDate: { type: string, format: date, nullable: true }
 *               identityType: { type: string }
 *               identityNumber: { type: string }
 *               email: { type: string, format: email }
 *               phone: { type: string }
 *               address: { type: string }
 *               status: { type: string, enum: [active, warning, suspended, withdrawn, deceased, pending, inactivo_liquidado], description: 'Opcional. Cambia el estado de membresía si la transición es válida; "Inactivo" corresponde a withdrawn.' }
 *               contacts:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [kind, value]
 *                   properties:
 *                     kind: { type: string, enum: [email, phone, mobile, address, other] }
 *                     value: { type: string }
 *                     isPrimary: { type: boolean }
 *               version: { type: integer, minimum: 1 }
 *               reason: { type: string, maxLength: 500 }
 *     responses:
 *       200:
 *         description: Ficha actualizada
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 *       404:
 *         description: Socio inexistente
 *       409:
 *         description: Conflicto de versión o dato duplicado
 *       422:
 *         description: Datos inválidos (`VALIDATION_ERROR`)
 */
membersRouter.get(
  '/:memberId',
  authenticateJwt,
  requireSelfOrPermission(['members.manage', 'members.read'], {
    memberIdParam: 'memberId',
  }),
  membersController.get,
)

/**
 * @openapi
 * /api/v1/members/{memberId}/savings-history:
 *   get:
 *     tags: [Members]
 *     summary: Aporte inicial e historial de ahorros del socio
 *     description: |
 *       Solo lectura. Devuelve el resumen del aporte inicial, el total ahorrado
 *       y la lista de movimientos del socio ordenada por fecha descendente.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: memberId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Resumen e historial de ahorros del socio }
 *       403: { description: Permiso insuficiente (`FORBIDDEN`) }
 *       404: { description: Socio inexistente en la organización }
 */
membersRouter.get(
  '/:memberId/savings-history',
  authenticateJwt,
  requireSelfOrPermission(['members.manage', 'members.read'], {
    memberIdParam: 'memberId',
  }),
  membersController.savingsHistory,
)

membersRouter.patch(
  '/:memberId',
  authenticateJwt,
  requirePermission('members.manage'),
  validateBody(updateMemberSchema),
  membersController.update,
)

/**
 * @openapi
 * /api/v1/members/{memberId}/status:
 *   patch:
 *     tags: [Members]
 *     summary: Cambiar el estado de membresía
 *     description: |
 *       Requiere `members.manage`. Valida la transición, exige motivo, registra
 *       el evento en `core.member_status_events` con el usuario responsable y
 *       escribe `member.status_changed` en `audit.audit_events`.
 *
 *       Transiciones permitidas:
 *       - `active` → `warning`, `suspended`, `withdrawn`, `deceased`
 *       - `warning` → `active`, `suspended`, `withdrawn`, `deceased`
 *       - `suspended` → `active`, `warning`, `withdrawn`, `deceased`
 *       - `withdrawn` → `active` (reingreso)
 *       - `deceased` → ninguna (terminal)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: memberId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status, reason]
 *             properties:
 *               status: { type: string, enum: [active, warning, suspended, withdrawn, deceased] }
 *               reason: { type: string, minLength: 3, maxLength: 180 }
 *               effectiveOn: { type: string, format: date }
 *               note: { type: string, maxLength: 2000 }
 *               contributionMissesAtDecision: { type: integer, minimum: 0, maximum: 120 }
 *               version: { type: integer, minimum: 1 }
 *     responses:
 *       200:
 *         description: Estado actualizado y evento registrado
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 *       404:
 *         description: Socio inexistente
 *       409:
 *         description: Estado sin cambios o conflicto de versión
 *       422:
 *         description: Transición inválida o datos inválidos
 */
membersRouter.patch(
  '/:memberId/status',
  authenticateJwt,
  requirePermission('members.manage'),
  validateBody(changeMemberStatusSchema),
  membersController.changeStatus,
)

/**
 * @openapi
 * /api/v1/members/{memberId}/documents:
 *   post:
 *     tags: [Members]
 *     summary: Adjuntar un documento al expediente del socio
 *     description: |
 *       Requiere `members.manage`. Recibe el archivo en base64, lo almacena en
 *       el repositorio local de documentos, calcula SHA-256 y registra el
 *       metadato en `documents.files` y `core.member_documents`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: memberId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       201: { description: Documento registrado }
 *       403: { description: Permiso insuficiente }
 *       422: { description: Archivo inválido o demasiado grande }
 */
/**
 * @openapi
 * /api/v1/members/{memberId}/cedula-pdf:
 *   post:
 *     tags: [Members]
 *     summary: Subir el PDF de la cédula de identidad del socio
 *     description: |
 *       Requiere `members.manage`. Recibe `multipart/form-data` con el archivo
 *       en el campo `file`. Solo acepta PDF (`application/pdf`, firma `%PDF-`)
 *       de hasta 5 MB. Lo guarda en `uploads/socios/cedulas/` y registra la
 *       ruta, nombre, tamaño y fecha en `core.members`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: memberId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               file: { type: string, format: binary }
 *     responses:
 *       201: { description: PDF de la cédula registrado }
 *       413: { description: El archivo supera 5 MB }
 *       422: { description: Archivo ausente o formato inválido }
 *   get:
 *     tags: [Members]
 *     summary: Ver o descargar el PDF de la cédula del socio
 *     description: |
 *       Requiere `members.manage` o `members.read`. Por defecto responde como
 *       descarga (`attachment`); con `?inline=1` responde para visualización.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: memberId, required: true, schema: { type: string, format: uuid } }
 *       - { in: query, name: inline, schema: { type: string, enum: ['1', 'true'] } }
 *     responses:
 *       200: { description: Archivo PDF binario }
 *       404: { description: El socio no tiene PDF de cédula cargado }
 */
membersRouter.post(
  '/:memberId/cedula-pdf',
  authenticateJwt,
  requirePermission('members.manage'),
  uploadCedulaPdfMiddleware,
  membersController.uploadCedulaPdf,
)

membersRouter.get(
  '/:memberId/cedula-pdf',
  authenticateJwt,
  requireAnyPermission('members.manage', 'members.read'),
  membersController.downloadCedulaPdf,
)

membersRouter.post(
  '/:memberId/documents',
  authenticateJwt,
  requirePermission('members.manage'),
  validateBody(uploadMemberDocumentSchema),
  membersController.uploadDocument,
)

/**
 * @openapi
 * /api/v1/members/{memberId}/planilla-luz:
 *   post:
 *     tags: [Members]
 *     summary: Subir la planilla de luz del socio
 *     description: |
 *       Requiere `members.manage`. Recibe `multipart/form-data` con el archivo
 *       en el campo `file`. Acepta PDF o imagen (JPG, JPEG, PNG, WEBP) de hasta
 *       5 MB. Se guarda en el expediente digital como documento tipo
 *       `planilla_luz`; si ya existe una planilla activa se reemplaza.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: memberId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             properties:
 *               file: { type: string, format: binary }
 *     responses:
 *       201: { description: Planilla de luz registrada }
 *       413: { description: El archivo supera 5 MB }
 *       422: { description: Archivo ausente o formato inválido }
 */
membersRouter.post(
  '/:memberId/planilla-luz',
  authenticateJwt,
  requirePermission('members.manage'),
  uploadPlanillaLuzMiddleware,
  membersController.uploadPlanillaLuz,
)

/**
 * @openapi
 * /api/v1/members/{memberId}/documents/{documentId}/download:
 *   get:
 *     tags: [Members]
 *     summary: Descargar un documento del expediente
 *     description: Requiere `members.manage` o `members.read`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: memberId, required: true, schema: { type: string, format: uuid } }
 *       - { in: path, name: documentId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Archivo binario }
 *       404: { description: Documento o archivo inexistente }
 */
membersRouter.get(
  '/:memberId/documents/:documentId/download',
  authenticateJwt,
  requireAnyPermission('members.manage', 'members.read'),
  membersController.downloadDocument,
)

/**
 * @openapi
 * /api/v1/members/{memberId}/reset-access:
 *   post:
 *     tags: [Members]
 *     summary: Restablecer el acceso al Portal de Socios
 *     description: |
 *       Requiere `members.manage`. Genera una nueva contraseña temporal,
 *       invalida las sesiones activas del socio y devuelve las credenciales
 *       una sola vez para que la administración las comparta por WhatsApp.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: memberId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Credenciales temporales generadas
 *       401:
 *         description: Token ausente, inválido o sesión revocada
 *       403:
 *         description: Permiso insuficiente (`FORBIDDEN`)
 *       404:
 *         description: Socio inexistente
 *       409:
 *         description: El socio no admite restablecimiento de acceso
 */
membersRouter.post(
  '/:memberId/reset-access',
  authenticateJwt,
  requirePermission('members.manage'),
  membersController.resetAccess,
)
