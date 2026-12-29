import type { Request } from 'express'
import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import {
  requireAnyPermission,
  requirePermission,
} from '../../middlewares/requirePermission'
import { requireSelfOrPermission } from '../../middlewares/requireSelfOrPermission'
import { validateBody } from '../../middlewares/validateBody'
import { associationIdFrom } from '../../utils/requestContext'
import { creditController } from './credit.controller'
import {
  accrualSimulationSchema,
  committeeDecisionSchema,
  committeeReviewSchema,
  createApplicationSchema,
  createExtensionRequestSchema,
  createPolicySchema,
  decisionSchema,
  disburseSchema,
  evaluateApplicationSchema,
  evaluateEligibilitySchema,
  loanPaymentSchema,
  managementReviewSchema,
  policyStatusSchema,
  presidencyDecisionSchema,
  receiveWindowApplicationSchema,
  recommendationSchema,
  registerApplicationDocumentSchema,
  requestDocumentsSchema,
  reviewExtensionRequestSchema,
  submitOfficialCreditRequestSchema,
  updateApplicationSchema,
  updatePolicySchema,
  uploadSignedDocumentSchema,
} from './credit.schema'
import { creditService } from './credit.service'

function applicationOwner(req: Request) {
  return creditService
    .applicationOwner(req.params.applicationId ?? '', associationIdFrom(req))
    .then((memberId) => ({ memberId }))
}

function loanOwner(req: Request) {
  return creditService
    .loanOwner(req.params.loanId ?? '', associationIdFrom(req))
    .then((memberId) => ({ memberId }))
}

function receiptOwner(req: Request) {
  return creditService
    .receiptOwner(req.params.receiptId ?? '', associationIdFrom(req))
    .then((memberId) => ({ memberId }))
}

export const creditRouter = Router()

/**
 * @openapi
 * /api/v1/credit/policies:
 *   get:
 *     tags: [Credit]
 *     summary: Lista políticas y líneas de crédito
 *     description: Devuelve cada producto con su versión de política vigente.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Políticas y productos }
 *       401: { description: Token ausente o inválido }
 *       403: { description: Permiso insuficiente }
 *   post:
 *     tags: [Credit]
 *     summary: Crea un producto y su primera versión de política
 *     description: Requiere `loans.policy`. Valida rangos de monto, plazo y tasa.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Política creada }
 *       409: { description: Código de producto duplicado }
 *       422: { description: Datos inválidos }
 */
creditRouter.get(
  '/policies',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply', 'loans.policy'),
  creditController.listPolicies,
)

creditRouter.post(
  '/policies',
  authenticateJwt,
  requirePermission('loans.policy'),
  validateBody(createPolicySchema),
  creditController.createPolicy,
)

/**
 * @openapi
 * /api/v1/credit/policies/{policyId}:
 *   patch:
 *     tags: [Credit]
 *     summary: Crea una nueva versión de la política
 *     description: Requiere `loans.policy`. La versión anterior se cierra y no afecta préstamos existentes.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: policyId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Nueva versión de política }
 *       404: { description: Política inexistente }
 *       422: { description: Datos inválidos }
 */
creditRouter.patch(
  '/policies/:policyId',
  authenticateJwt,
  requirePermission('loans.policy'),
  validateBody(updatePolicySchema),
  creditController.updatePolicy,
)

/**
 * @openapi
 * /api/v1/credit/policies/{policyId}/status:
 *   patch:
 *     tags: [Credit]
 *     summary: Activa o desactiva un producto de crédito
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: policyId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [active]
 *             properties:
 *               active: { type: boolean }
 *               reason: { type: string }
 *     responses:
 *       200: { description: Estado actualizado }
 *       404: { description: Política inexistente }
 */
creditRouter.patch(
  '/policies/:policyId/status',
  authenticateJwt,
  requirePermission('loans.policy'),
  validateBody(policyStatusSchema),
  creditController.setPolicyStatus,
)

/**
 * @openapi
 * /api/v1/credit/settings:
 *   get:
 *     tags: [Credit]
 *     summary: Configuración de crédito vigente
 *     description: Plan de aportación, aporte mínimo y parámetros de la política activa.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Configuración de crédito }
 */
/**
 * @openapi
 * /api/v1/credit/profit-distributions:
 *   get:
 *     tags: [Credit]
 *     summary: Distribuciones de rendimientos del fondo voluntario
 *     description: Requiere `loans.read` o `treasury.read`.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Distribuciones paginadas }
 *   post:
 *     tags: [Credit]
 *     summary: Distribuir rendimientos del fondo voluntario
 *     description: |
 *       Requiere `credit.profit_distribute`. Calcula el rendimiento proporcional
 *       al saldo promedio diario, acredita el fondo voluntario y genera un
 *       comprobante secuencial por socio. Acepta `Idempotency-Key`.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Distribución registrada }
 *       200: { description: Reintento idempotente }
 *       409: { description: El período ya fue distribuido }
 *       422: { description: Período no cerrado o saldos/ingresos insuficientes }
 */
creditRouter.get(
  '/profit-distributions',
  authenticateJwt,
  requireAnyPermission('loans.read', 'treasury.read'),
  creditController.listProfitDistributions,
)

creditRouter.post(
  '/profit-distributions',
  authenticateJwt,
  requirePermission('credit.profit_distribute'),
  creditController.createProfitDistribution,
)

creditRouter.post(
  '/profit-distributions/preview',
  authenticateJwt,
  requirePermission('credit.profit_distribute'),
  creditController.previewProfitDistribution,
)

creditRouter.get(
  '/profit-distributions/:batchId',
  authenticateJwt,
  requireAnyPermission('loans.read', 'treasury.read'),
  creditController.getProfitDistribution,
)

creditRouter.get(
  '/settings',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply', 'loans.policy'),
  creditController.getSettings,
)

/**
 * @openapi
 * /api/v1/credit/window/members:
 *   get:
 *     tags: [Credit]
 *     summary: Socios activos para recepción en Ventanilla
 *     description: Requiere `loans.window`. Lista mínima de socios activos para el formulario de recepción.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Socios activos }
 * /api/v1/credit/window/applications:
 *   get:
 *     tags: [Credit]
 *     summary: Historial de recepciones de Ventanilla
 *     description: Requiere `loans.window`.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Solicitudes recibidas paginadas }
 *   post:
 *     tags: [Credit]
 *     summary: Recibe una solicitud física en Ventanilla con checklist documental
 *     description: |
 *       Requiere `loans.window`. Valida socio activo, producto del catálogo,
 *       monto dentro del rango, plazo y modalidad. Exige los tres documentos
 *       del checklist (Solicitud firmada, Copia de cédula y Planilla de luz en
 *       PDF/imagen) y crea la solicitud en estado `recibida_comite`.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Solicitud recibida en estado recibida_comite }
 *       409: { description: Socio inactivo o producto inactivo }
 *       422: { description: Datos, monto o checklist inválidos }
 */
creditRouter.get(
  '/window/members',
  authenticateJwt,
  requireAnyPermission(
    'loans.window',
    'loans.apply',
    'loans.read',
    'loans.committee_approve',
    'loans.presidency_approve',
    'loans.disburse',
    'loans.policy',
  ),
  creditController.listWindowMembers,
)

creditRouter.get(
  '/window/applications',
  authenticateJwt,
  requirePermission('loans.window'),
  creditController.listWindowApplications,
)

creditRouter.post(
  '/window/applications',
  authenticateJwt,
  requirePermission('loans.window'),
  validateBody(receiveWindowApplicationSchema),
  creditController.receiveWindowApplication,
)

/**
 * @openapi
 * /api/v1/credit/committee/applications:
 *   get:
 *     tags: [Credit]
 *     summary: Bandeja del Comité/Mesa de Crédito
 *     description: |
 *       Requiere `loans.committee_approve`. Devuelve únicamente solicitudes en
 *       estado `recibida_comite` (pendientes) y el historial ya dictaminado
 *       por el Comité. No expone solicitudes para desembolso ni contabilidad.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Solicitudes pendientes e historial del Comité }
 * /api/v1/credit/applications/{applicationId}/committee-review:
 *   post:
 *     tags: [Credit]
 *     summary: Aprueba y remite a Gerencia o rechaza en Comité
 *     description: |
 *       Requiere `loans.committee_approve`. Solo permite `recibida_comite` →
 *       `en_revision_gerencia` (aprobación) o `rechazada_comite` (rechazo con
 *       motivo obligatorio). Registra usuario, rol, fecha y observación.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Dictamen del Comité registrado }
 *       409: { description: Transición de estado inválida }
 *       422: { description: Datos inválidos o monto fuera de política }
 */
creditRouter.post(
  '/request-form/applications',
  authenticateJwt,
  requireAnyPermission(
    'loans.window',
    'loans.apply',
    'loans.read',
    'loans.committee_approve',
    'loans.presidency_approve',
    'loans.disburse',
    'loans.policy',
  ),
  validateBody(submitOfficialCreditRequestSchema),
  creditController.submitOfficialRequest,
)

creditRouter.get(
  '/committee/applications',
  authenticateJwt,
  requirePermission('loans.committee_approve'),
  creditController.listCommitteeApplications,
)

creditRouter.post(
  '/applications/:applicationId/committee-review',
  authenticateJwt,
  requirePermission('loans.committee_approve'),
  validateBody(committeeReviewSchema),
  creditController.committeeReview,
)

/**
 * @openapi
 * /api/v1/credit/management/applications:
 *   get:
 *     tags: [Credit]
 *     summary: Bandeja de Gerencia y Desembolso
 *     description: |
 *       Requiere `loans.presidency_approve` o `loans.disburse`. Devuelve
 *       únicamente solicitudes en `en_revision_gerencia`, `aprobada_gerencia`
 *       y `desembolsado`. Nunca solicitudes pendientes de Comité.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Bandeja separada por etapa de Gerencia/Desembolso }
 * /api/v1/credit/applications/{applicationId}/management-review:
 *   post:
 *     tags: [Credit]
 *     summary: Aprueba o rechaza en Gerencia
 *     description: |
 *       Requiere `loans.presidency_approve`. Solo permite
 *       `en_revision_gerencia` → `aprobada_gerencia` o `rechazada_gerencia`
 *       (rechazo con motivo obligatorio). Registra usuario, rol, fecha y
 *       observación.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Decisión de Gerencia registrada }
 *       409: { description: Transición de estado inválida }
 *       422: { description: Datos inválidos o monto fuera de política }
 */
creditRouter.get(
  '/management/applications',
  authenticateJwt,
  requireAnyPermission('loans.presidency_approve', 'loans.disburse'),
  creditController.listManagementApplications,
)

creditRouter.post(
  '/applications/:applicationId/management-review',
  authenticateJwt,
  requirePermission('loans.presidency_approve'),
  validateBody(managementReviewSchema),
  creditController.managementReview,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/signed-document:
 *   post:
 *     tags: [Credit]
 *     summary: Sube el documento firmado por Comité, Garante y Responsable
 *     description: |
 *       Adjunta el PDF o imagen firmada a la solicitud. Si está en
 *       `pendiente_firma`, la envía a `en_revision_gerencia`; en
 *       `en_revision_gerencia` permite reemplazar el archivo. Guarda archivo,
 *       fecha y usuario en `credit.application_documents`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Documento firmado registrado }
 *       409: { description: Estado no permite subir documento firmado }
 *       422: { description: Archivo inválido }
 *   get:
 *     tags: [Credit]
 *     summary: Descarga o vista previa del documento firmado
 *     description: Devuelve el último documento firmado para revisión de Gerencia.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *       - { in: query, name: inline, schema: { type: string, enum: ['1', 'true'] } }
 *     responses:
 *       200: { description: Archivo PDF o imagen }
 *       404: { description: Sin documento firmado }
 */
creditRouter.post(
  '/applications/:applicationId/signed-document',
  authenticateJwt,
  requireAnyPermission(
    'loans.committee_approve',
    'loans.presidency_approve',
    'loans.disburse',
    'loans.window',
    'loans.apply',
    'loans.read',
  ),
  requireSelfOrPermission(
    [
      'loans.committee_approve',
      'loans.presidency_approve',
      'loans.disburse',
      'loans.window',
      'loans.read',
    ],
    { owner: applicationOwner },
  ),
  validateBody(uploadSignedDocumentSchema),
  creditController.uploadSignedDocument,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/documents/{documentType}:
 *   get:
 *     tags: [Credit]
 *     summary: Vista previa o descarga de cédula / planilla de luz
 *     description: |
 *       Requiere sesión y rol autorizado (Comité de Crédito, Gerencia o
 *       Administración). `documentType` admite `cedula` o `planilla_luz`.
 *       Sin `?download=true` responde `Content-Disposition: inline` para vista
 *       previa; con `?download=true` responde `attachment` para descargar el
 *       archivo original.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *       - { in: path, name: documentType, required: true, schema: { type: string, enum: [cedula, planilla_luz] } }
 *       - { in: query, name: download, schema: { type: string, enum: ['true', '1'] } }
 *     responses:
 *       200: { description: Archivo PDF o imagen }
 *       403: { description: Permiso insuficiente }
 *       404: { description: Documento o archivo no adjuntado }
 */
creditRouter.get(
  '/applications/:applicationId/documents/:documentType',
  authenticateJwt,
  requireAnyPermission(
    'loans.committee_approve',
    'loans.presidency_approve',
    'loans.disburse',
    'members.manage',
  ),
  creditController.downloadApplicationDocument,
)

creditRouter.get(
  '/applications/:applicationId/signed-document',
  authenticateJwt,
  requireAnyPermission(
    'loans.committee_approve',
    'loans.presidency_approve',
    'loans.disburse',
    'loans.window',
    'loans.apply',
    'loans.read',
  ),
  requireSelfOrPermission(
    [
      'loans.committee_approve',
      'loans.presidency_approve',
      'loans.disburse',
      'loans.window',
      'loans.read',
    ],
    { owner: applicationOwner },
  ),
  creditController.downloadSignedDocument,
)

/**
 * @openapi
 * /api/v1/credit/eligibility/evaluate:
 *   post:
 *     tags: [Credit]
 *     summary: Evalúa la elegibilidad de un socio
 *     description: |
 *       Valida antigüedad, estado activo, aportaciones, mora y topes de
 *       endeudamiento. Calcula el límite por ahorro, capacidad de pago e historial.
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [memberId, policyId]
 *             properties:
 *               memberId: { type: string, format: uuid }
 *               policyId: { type: string, format: uuid }
 *               cutoffDate: { type: string, format: date }
 *               termMonths: { type: integer }
 *               amount: { type: string }
 *               monthlyIncome: { type: string }
 *               monthlyExpenses: { type: string }
 *               monthlyDebts: { type: string }
 *     responses:
 *       200: { description: Resultado de elegibilidad y límites }
 *       403: { description: Consulta de otro socio }
 *       404: { description: Socio o política inexistente }
 *       422: { description: Datos inválidos }
 */
creditRouter.post(
  '/eligibility/evaluate',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply', 'loans.evaluate'),
  validateBody(evaluateEligibilitySchema),
  creditController.evaluateEligibility,
)

/**
 * @openapi
 * /api/v1/credit/applications:
 *   get:
 *     tags: [Credit]
 *     summary: Lista solicitudes de crédito
 *     description: Un socio solo ve sus solicitudes; los perfiles de crédito ven todo el padrón.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string } }
 *       - { in: query, name: memberId, schema: { type: string, format: uuid } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *     responses:
 *       200: { description: Solicitudes paginadas }
 *       403: { description: Consulta de otro socio }
 *   post:
 *     tags: [Credit]
 *     summary: Crea una solicitud de crédito
 *     description: Nace en borrador o presentada con `submit=true`. Valida política y elegibilidad.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Solicitud creada }
 *       403: { description: Socio ajeno }
 *       422: { description: Datos o elegibilidad inválidos }
 */
creditRouter.get(
  '/applications',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply'),
  creditController.listApplications,
)

creditRouter.post(
  '/applications',
  authenticateJwt,
  requireAnyPermission('loans.apply', 'loans.read'),
  validateBody(createApplicationSchema),
  creditController.createApplication,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}:
 *   get:
 *     tags: [Credit]
 *     summary: Detalle de una solicitud
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Solicitud con evaluaciones, recomendaciones y decisiones }
 *       403: { description: Solicitud de otro socio }
 *       404: { description: Solicitud inexistente }
 *   patch:
 *     tags: [Credit]
 *     summary: Edita una solicitud en borrador
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Solicitud actualizada }
 *       409: { description: Estado o versión incompatible }
 */
creditRouter.get(
  '/applications/:applicationId',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply'),
  requireSelfOrPermission('loans.read', { owner: applicationOwner }),
  creditController.getApplication,
)

creditRouter.patch(
  '/applications/:applicationId',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply'),
  requireSelfOrPermission('loans.read', { owner: applicationOwner }),
  validateBody(updateApplicationSchema),
  creditController.updateApplication,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/submit:
 *   post:
 *     tags: [Credit]
 *     summary: Presenta una solicitud
 *     description: Revalida elegibilidad y límite antes de pasar a `submitted`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Solicitud presentada }
 *       409: { description: Transición inválida }
 *       422: { description: No elegible o monto excedido }
 */
creditRouter.post(
  '/applications/:applicationId/submit',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply'),
  requireSelfOrPermission('loans.read', { owner: applicationOwner }),
  creditController.submitApplication,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/documents:
 *   post:
 *     tags: [Credit]
 *     summary: Registra un documento obligatorio del checklist de crédito
 *     description: |
 *       Checklist obligatorio: solicitud_credito, cedula y planilla_luz.
 *       Acepta archivo adjunto en base64 o registro con referencia/nota.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       201: { description: Solicitud actualizada con checklist documental }
 *       409: { description: La solicitud ya no admite documentos }
 *       422: { description: Documento inválido }
 */
creditRouter.post(
  '/applications/:applicationId/documents',
  authenticateJwt,
  requireAnyPermission(
    'loans.evaluate',
    'loans.request-documents',
    'loans.collect',
    'members.manage',
  ),
  validateBody(registerApplicationDocumentSchema),
  creditController.registerDocument,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/committee-decision:
 *   post:
 *     tags: [Credit]
 *     summary: Aprueba o rechaza en Comité de Crédito (nivel 1)
 *     description: |
 *       Requiere `loans.committee_approve`. Solo se permite de lunes a jueves
 *       (hora de Ecuador). Pasa la solicitud a `aprobado_comite` o `rejected`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Decisión del Comité registrada }
 *       409: { description: Fuera de días hábiles o estado inválido }
 *       422: { description: Checklist incompleto o no elegible }
 */
creditRouter.post(
  '/applications/:applicationId/committee-decision',
  authenticateJwt,
  requirePermission('loans.committee_approve'),
  validateBody(committeeDecisionSchema),
  creditController.committeeDecision,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/presidency-decision:
 *   post:
 *     tags: [Credit]
 *     summary: Aprueba o rechaza por Presidencia (nivel 2, decisión final)
 *     description: Requiere `loans.presidency_approve` y estado `aprobado_comite`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Decisión de Presidencia registrada }
 *       409: { description: La solicitud no tiene aprobación previa del Comité }
 *       422: { description: Monto o elegibilidad inválidos }
 */
creditRouter.post(
  '/applications/:applicationId/presidency-decision',
  authenticateJwt,
  requirePermission('loans.presidency_approve'),
  validateBody(presidencyDecisionSchema),
  creditController.presidencyDecision,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/request-documents:
 *   post:
 *     tags: [Credit]
 *     summary: Solicita documentación adicional
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Documentos solicitados }
 *       409: { description: Transición inválida }
 */
creditRouter.post(
  '/applications/:applicationId/request-documents',
  authenticateJwt,
  requirePermission('loans.request-documents'),
  validateBody(requestDocumentsSchema),
  creditController.requestDocuments,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/evaluate:
 *   post:
 *     tags: [Credit]
 *     summary: Evalúa una solicitud
 *     description: Recalcula elegibilidad en el servidor y guarda una evaluación.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Solicitud evaluada }
 *       409: { description: Transición inválida }
 */
creditRouter.post(
  '/applications/:applicationId/evaluate',
  authenticateJwt,
  requirePermission('loans.evaluate'),
  validateBody(evaluateApplicationSchema),
  creditController.evaluateApplication,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/recommendation:
 *   post:
 *     tags: [Credit]
 *     summary: Registra recomendación favorable o desfavorable
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Recomendación registrada }
 *       409: { description: Evaluación o transición requerida }
 */
creditRouter.post(
  '/applications/:applicationId/recommendation',
  authenticateJwt,
  requirePermission('loans.recommend'),
  validateBody(recommendationSchema),
  creditController.recommendApplication,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/decision:
 *   post:
 *     tags: [Credit]
 *     summary: Aprueba o rechaza una solicitud
 *     description: Exige recomendación previa. Al aprobar revalida elegibilidad y límite.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Decisión registrada }
 *       409: { description: Recomendación requerida }
 *       422: { description: No elegible o monto excedido }
 */
creditRouter.post(
  '/applications/:applicationId/decision',
  authenticateJwt,
  requirePermission('loans.decide'),
  validateBody(decisionSchema),
  creditController.decideApplication,
)

/**
 * @openapi
 * /api/v1/credit/applications/{applicationId}/disburse:
 *   post:
 *     tags: [Credit]
 *     summary: Registra contabilidad y desembolsa un crédito aprobado por Gerencia
 *     description: |
 *       Requiere `loans.disburse` e `Idempotency-Key`. Solo permite estado
 *       `aprobada_gerencia` → `desembolsado`. En una transacción crea el
 *       préstamo, el cronograma de cuotas según la modalidad de pago
 *       (`CAPITAL_MAS_INTERES` o `SOLO_INTERES`), el egreso del fondo de crédito,
 *       el comprobante de desembolso y el asiento contable cuadrado
 *       (débito cartera / crédito caja).
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: applicationId, required: true, schema: { type: string, format: uuid } }
 *       - { in: header, name: Idempotency-Key, schema: { type: string } }
 *     responses:
 *       201: { description: Préstamo creado }
 *       200: { description: Reintento idempotente }
 *       409: { description: Solicitud no aprobada }
 *       422: { description: Elegibilidad o fondos insuficientes }
 */
creditRouter.post(
  '/applications/:applicationId/disburse',
  authenticateJwt,
  requirePermission('loans.disburse'),
  validateBody(disburseSchema),
  creditController.disburseApplication,
)

/**
 * @openapi
 * /api/v1/credit/receipts/{receiptId}:
 *   get:
 *     tags: [Credit]
 *     summary: Comprobante de pago de crédito
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: receiptId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Comprobante con imputaciones }
 *       403: { description: Comprobante de otro socio }
 *       404: { description: Comprobante inexistente }
 */
creditRouter.get(
  '/receipts/:receiptId',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply', 'loans.collect'),
  requireSelfOrPermission('loans.read', { owner: receiptOwner }),
  creditController.getReceipt,
)

/**
 * @openapi
 * /api/v1/credit/extension-requests:
 *   get:
 *     tags: [Credit]
 *     summary: Lista solicitudes de prórroga/justificación de no pago
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Solicitudes paginadas }
 */
creditRouter.get(
  '/extension-requests',
  authenticateJwt,
  requireAnyPermission(
    'loans.read',
    'loans.apply',
    'loans.collect',
    'loans.evaluate',
    'loans.committee_approve',
    'loans.presidency_approve',
  ),
  creditController.listExtensionRequests,
)

creditRouter.post(
  '/extension-requests/:requestId/review',
  authenticateJwt,
  requireAnyPermission(
    'loans.committee_approve',
    'loans.presidency_approve',
    'loans.collect',
    'members.manage',
  ),
  validateBody(reviewExtensionRequestSchema),
  creditController.reviewExtensionRequest,
)

/**
 * @openapi
 * /api/v1/credit/nomina:
 *   get:
 *     tags: [Credit]
 *     summary: Nómina de cuotas por cobrar (y saldo de capital pendiente)
 *     description: |
 *       Lista las cuotas de los créditos con socio, modalidad, número de cuota,
 *       plazo, capital, interés, total a pagar y saldo de capital restante.
 *       Un socio solo ve sus propias cuotas.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [por_cobrar, overdue, paid, all] } }
 *       - { in: query, name: loanId, schema: { type: string, format: uuid } }
 *       - { in: query, name: memberId, schema: { type: string, format: uuid } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 50 } }
 *     responses:
 *       200: { description: Cuotas paginadas con totales de cobro }
 */
creditRouter.get(
  '/nomina',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply', 'loans.collect'),
  creditController.getNomina,
)

export const loansRouter = Router()

/**
 * @openapi
 * /api/v1/loans/{loanId}/installments/{installmentId}/extension-requests:
 *   post:
 *     tags: [Loans]
 *     summary: Registra una solicitud de justificación de no pago o prórroga
 *     description: |
 *       Se registra sobre cuotas vencidas o por vencer antes de ejecutar
 *       cualquier descuento automático contra ahorros o garantías. Adjunta
 *       motivo y opcionalmente documento o referencia.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: loanId, required: true, schema: { type: string, format: uuid } }
 *       - { in: path, name: installmentId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       201: { description: Solicitud registrada }
 *       409: { description: Cuota pagada o prórroga pendiente existente }
 */
loansRouter.post(
  '/:loanId/installments/:installmentId/extension-requests',
  authenticateJwt,
  requireAnyPermission(
    'loans.collect',
    'loans.evaluate',
    'loans.request-documents',
    'members.manage',
  ),
  validateBody(createExtensionRequestSchema),
  creditController.createExtensionRequest,
)

/**
 * @openapi
 * /api/v1/loans:
 *   get:
 *     tags: [Loans]
 *     summary: Lista préstamos
 *     description: Un socio solo ve sus préstamos; tesorería y crédito ven todo el padrón.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string } }
 *       - { in: query, name: memberId, schema: { type: string, format: uuid } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *     responses:
 *       200: { description: Préstamos paginados }
 *       403: { description: Consulta de otro socio }
 */
loansRouter.get(
  '/',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply', 'loans.collect'),
  creditController.listLoans,
)

/**
 * @openapi
 * /api/v1/loans/{loanId}:
 *   get:
 *     tags: [Loans]
 *     summary: Detalle de un préstamo y sus condiciones
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: loanId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Préstamo con cronograma, devengos y comprobantes }
 *       403: { description: Préstamo de otro socio }
 *       404: { description: Préstamo inexistente }
 */
loansRouter.get(
  '/:loanId',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply', 'loans.collect'),
  requireSelfOrPermission('loans.read', { owner: loanOwner }),
  creditController.getLoan,
)

/**
 * @openapi
 * /api/v1/loans/{loanId}/schedule:
 *   get:
 *     tags: [Loans]
 *     summary: Cronograma de cuotas
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: loanId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Cuotas con estado y montos pagados }
 *       403: { description: Préstamo de otro socio }
 */
loansRouter.get(
  '/:loanId/schedule',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply', 'loans.collect'),
  requireSelfOrPermission('loans.read', { owner: loanOwner }),
  creditController.getSchedule,
)

/**
 * @openapi
 * /api/v1/loans/{loanId}/accruals:
 *   get:
 *     tags: [Loans]
 *     summary: Devengos de interés del préstamo
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: loanId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Devengos con asiento contable }
 *       403: { description: Préstamo de otro socio }
 */
loansRouter.get(
  '/:loanId/accruals',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply', 'loans.collect'),
  requireSelfOrPermission('loans.read', { owner: loanOwner }),
  creditController.getAccruals,
)

/**
 * @openapi
 * /api/v1/loans/{loanId}/accruals/simulate:
 *   post:
 *     tags: [Loans]
 *     summary: Genera devengos de interés hasta una fecha de corte
 *     description: Es idempotente por préstamo, cuota y período. Registra asientos de interés por cobrar.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: loanId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [cutoffDate]
 *             properties:
 *               cutoffDate: { type: string, format: date }
 *     responses:
 *       200: { description: Devengos generados }
 *       403: { description: Préstamo de otro socio }
 *       422: { description: Fecha inválida }
 */
loansRouter.post(
  '/:loanId/accruals/simulate',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.collect'),
  requireSelfOrPermission('loans.collect', { owner: loanOwner }),
  validateBody(accrualSimulationSchema),
  creditController.simulateAccruals,
)

/**
 * @openapi
 * /api/v1/loans/{loanId}/receipts:
 *   get:
 *     tags: [Loans]
 *     summary: Comprobantes de pago del préstamo
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: loanId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Comprobantes del préstamo }
 *       403: { description: Préstamo de otro socio }
 */
loansRouter.get(
  '/:loanId/receipts',
  authenticateJwt,
  requireAnyPermission('loans.read', 'loans.apply', 'loans.collect'),
  requireSelfOrPermission('loans.read', { owner: loanOwner }),
  creditController.getLoanReceipts,
)

/**
 * @openapi
 * /api/v1/loans/{loanId}/payments:
 *   post:
 *     tags: [Loans]
 *     summary: Registra el pago de una cuota
 *     description: |
 *       Requiere `loans.collect` e `Idempotency-Key`. Devenga interés vencido,
 *       imputa primero mora/interés y luego capital, actualiza saldos, crea el
 *       comprobante y el asiento cuadrado (caja / interés por cobrar / cartera).
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: loanId, required: true, schema: { type: string, format: uuid } }
 *       - { in: header, name: Idempotency-Key, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [amount]
 *             properties:
 *               amount: { type: string }
 *               method: { type: string, enum: [cash, bank_transfer, bank_deposit, card, check, other] }
 *               paidAt: { type: string, format: date }
 *               externalReference: { type: string }
 *               note: { type: string }
 *     responses:
 *       201: { description: Pago registrado }
 *       200: { description: Reintento idempotente }
 *       409: { description: Préstamo no pagable }
 *       422: { description: Pago excede la deuda }
 */
loansRouter.post(
  '/:loanId/payments',
  authenticateJwt,
  requirePermission('loans.collect'),
  validateBody(loanPaymentSchema),
  creditController.payLoan,
)
