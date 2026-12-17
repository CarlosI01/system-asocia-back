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
import { insuranceController } from './insurance.controller'
import {
  approveClaimSchema,
  coverageStatusSchema,
  createBeneficiarySchema,
  createClaimSchema,
  createCoverageSchema,
  createPolicySchema,
  deliverClaimSchema,
  evaluateClaimSchema,
  policyStatusSchema,
  putPolicySchema,
  rejectClaimSchema,
  updateBeneficiarySchema,
  updateCoverageSchema,
} from './insurance.schema'
import { insuranceService } from './insurance.service'

function policyOwner(req: Request) {
  return insuranceService
    .policyOwner(req.params.policyId ?? '', associationIdFrom(req))
    .then((memberId) => ({ memberId }))
}

function beneficiaryOwner(req: Request) {
  return insuranceService
    .beneficiaryOwner(req.params.beneficiaryId ?? '', associationIdFrom(req))
    .then((memberId) => ({ memberId }))
}

function claimOwner(req: Request) {
  return insuranceService
    .claimOwner(req.params.claimId ?? '', associationIdFrom(req))
    .then((memberId) => ({ memberId }))
}

const INSURANCE_READ = ['insurance.read', 'insurance.collect', 'members.manage'] as const

export const insuranceRouter = Router()

/**
 * @openapi
 * /api/v1/insurance/coverages:
 *   get:
 *     tags: [Insurance]
 *     summary: Catálogo de planes y coberturas de seguro
 *     description: |
 *       Requiere `insurance.read` o `insurance.collect`. Devuelve cada plan con
 *       su versión vigente, monto de cobertura, prima y condiciones. Un socio
 *       puede consultar el catálogo sin ver datos de otros socios.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: active, schema: { type: boolean } }
 *       - { in: query, name: includeVersions, schema: { type: boolean } }
 *     responses:
 *       200: { description: Planes de seguro }
 *       403: { description: Permiso insuficiente }
 *   post:
 *     tags: [Insurance]
 *     summary: Crea un plan de seguro y su primera versión
 *     description: Requiere `insurance.collect`. Usa el fondo `insurance` si no se indica `fundId`.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Plan creado }
 *       409: { description: Código duplicado }
 *       422: { description: Datos inválidos }
 */
insuranceRouter.get(
  '/coverages',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  insuranceController.listCoverages,
)

insuranceRouter.post(
  '/coverages',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(createCoverageSchema),
  insuranceController.createCoverage,
)

/**
 * @openapi
 * /api/v1/insurance/coverages/{programId}:
 *   get:
 *     tags: [Insurance]
 *     summary: Detalle de un plan y todas sus versiones
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: programId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Plan con versiones }
 *       404: { description: Plan inexistente }
 *   patch:
 *     tags: [Insurance]
 *     summary: Crea una nueva versión del plan
 *     description: Requiere `insurance.collect`. Cierra la versión anterior y conserva las pólizas existentes.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: programId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Nueva versión vigente }
 *       422: { description: Fecha de vigencia inválida }
 */
insuranceRouter.get(
  '/coverages/:programId',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  insuranceController.getCoverage,
)

insuranceRouter.patch(
  '/coverages/:programId',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(updateCoverageSchema),
  insuranceController.updateCoverage,
)

/**
 * @openapi
 * /api/v1/insurance/coverages/{programId}/status:
 *   patch:
 *     tags: [Insurance]
 *     summary: Activa o desactiva un plan de seguro
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: programId, required: true, schema: { type: string, format: uuid } }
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
 *       404: { description: Plan inexistente }
 */
insuranceRouter.patch(
  '/coverages/:programId/status',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(coverageStatusSchema),
  insuranceController.setCoverageStatus,
)

/**
 * @openapi
 * /api/v1/insurance/policy:
 *   get:
 *     tags: [Insurance]
 *     summary: Plan de seguro vigente
 *     description: Compatibilidad con el contrato de póliza inicial; devuelve el primer plan activo con versión vigente.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Plan vigente o null }
 *   put:
 *     tags: [Insurance]
 *     summary: Actualiza los parámetros del plan (nueva versión)
 *     description: Requiere `insurance.collect` y `programId`. Equivale a `PATCH /insurance/coverages/{programId}`.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Nueva versión del plan }
 *       422: { description: Datos inválidos }
 */
insuranceRouter.get(
  '/policy',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  insuranceController.getActivePolicy,
)

insuranceRouter.put(
  '/policy',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(putPolicySchema),
  insuranceController.putPolicyPlan,
)

/**
 * @openapi
 * /api/v1/insurance/policies:
 *   get:
 *     tags: [Insurance]
 *     summary: Pólizas por socio
 *     description: |
 *       Requiere `insurance.read` o `insurance.collect`. Un socio solo ve sus
 *       propias pólizas; tesorería y administración pueden filtrar por
 *       `memberId` o listar el padrón completo.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [pending, active, expired, lapsed, cancelled] } }
 *       - { in: query, name: memberId, schema: { type: string, format: uuid } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *     responses:
 *       200: { description: Pólizas paginadas con cobertura disponible }
 *       403: { description: Consulta de otro socio }
 *   post:
 *     tags: [Insurance]
 *     summary: Emite una póliza para un socio
 *     description: Requiere `insurance.collect`. Valida plan activo, versión vigente, fechas y duplicidad de póliza activa.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Póliza creada }
 *       409: { description: Plan inactivo o póliza activa duplicada }
 *       422: { description: Fechas o versión inválidas }
 */
insuranceRouter.get(
  '/policies',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  insuranceController.listPolicies,
)

insuranceRouter.post(
  '/policies',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(createPolicySchema),
  insuranceController.createPolicy,
)

/**
 * @openapi
 * /api/v1/insurance/policies/{policyId}:
 *   get:
 *     tags: [Insurance]
 *     summary: Detalle de una póliza
 *     description: Acceso propio o `insurance.collect`/`members.manage`; un socio no puede ver pólizas ajenas.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: policyId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Póliza, plan y cobertura disponible }
 *       403: { description: Póliza de otro socio }
 *       404: { description: Póliza inexistente }
 */
insuranceRouter.get(
  '/policies/:policyId',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  requireSelfOrPermission('insurance.collect', { owner: policyOwner }),
  insuranceController.getPolicy,
)

/**
 * @openapi
 * /api/v1/insurance/policies/{policyId}/status:
 *   patch:
 *     tags: [Insurance]
 *     summary: Cambia el estado de una póliza
 *     description: Requiere `insurance.collect`. Transiciones válidas pending→active/cancelled y active→expired/lapsed/cancelled.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: policyId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status, reason]
 *             properties:
 *               status: { type: string, enum: [pending, active, expired, lapsed, cancelled] }
 *               reason: { type: string }
 *     responses:
 *       200: { description: Estado actualizado }
 *       409: { description: Transición inválida }
 */
insuranceRouter.patch(
  '/policies/:policyId/status',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(policyStatusSchema),
  insuranceController.setPolicyStatus,
)

/**
 * @openapi
 * /api/v1/insurance/beneficiaries:
 *   get:
 *     tags: [Insurance]
 *     summary: Beneficiarios de un socio
 *     description: |
 *       Requiere `insurance.read` o `insurance.collect`. El socio solo puede
 *       consultar sus propios beneficiarios. Devuelve el porcentaje total y si
 *       la designación está completa (100%). La identificación se devuelve
 *       enmascarada (`identityLast4`); nunca el número completo.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: memberId, schema: { type: string, format: uuid } }
 *       - { in: query, name: includeInactive, schema: { type: boolean, default: false } }
 *     responses:
 *       200: { description: Beneficiarios y resumen de porcentajes }
 *       403: { description: Consulta de otro socio }
 *   post:
 *     tags: [Insurance]
 *     summary: Registra un beneficiario
 *     description: |
 *       El socio puede registrar los suyos y administración puede registrar los
 *       de cualquier socio. Valida que la suma activa de porcentajes no supere
 *       100%; si se omite el porcentaje se asigna el disponible. La identidad
 *       se cifra con AES-256-GCM y se indexa con HMAC.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Beneficiario creado }
 *       403: { description: Socio ajeno }
 *       422: { description: Porcentaje excedido o datos incompletos }
 */
insuranceRouter.get(
  '/beneficiaries',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  insuranceController.listBeneficiaries,
)

insuranceRouter.post(
  '/beneficiaries',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  requireSelfOrPermission('insurance.collect', { memberIdBody: 'memberId' }),
  validateBody(createBeneficiarySchema),
  insuranceController.createBeneficiary,
)

/**
 * @openapi
 * /api/v1/insurance/beneficiaries/{beneficiaryId}:
 *   get:
 *     tags: [Insurance]
 *     summary: Detalle de un beneficiario
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: beneficiaryId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Beneficiario con identificación enmascarada }
 *       403: { description: Beneficiario de otro socio }
 *   patch:
 *     tags: [Insurance]
 *     summary: Actualiza un beneficiario
 *     description: Revalida la suma de porcentajes y vuelve a dejar en revisión los cambios hechos por el propio socio.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: beneficiaryId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Beneficiario actualizado }
 *       422: { description: Porcentaje excedido }
 *   delete:
 *     tags: [Insurance]
 *     summary: Baja lógica de un beneficiario
 *     description: Marca `valid_to` con la fecha actual; no borra el registro ni el evento de auditoría.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: beneficiaryId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Beneficiario dado de baja }
 */
insuranceRouter.get(
  '/beneficiaries/:beneficiaryId',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  requireSelfOrPermission('insurance.collect', { owner: beneficiaryOwner }),
  insuranceController.getBeneficiary,
)

insuranceRouter.patch(
  '/beneficiaries/:beneficiaryId',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  requireSelfOrPermission('insurance.collect', { owner: beneficiaryOwner }),
  validateBody(updateBeneficiarySchema),
  insuranceController.updateBeneficiary,
)

insuranceRouter.delete(
  '/beneficiaries/:beneficiaryId',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  requireSelfOrPermission('insurance.collect', { owner: beneficiaryOwner }),
  insuranceController.deleteBeneficiary,
)

/**
 * @openapi
 * /api/v1/insurance/claims:
 *   get:
 *     tags: [Insurance]
 *     summary: Reclamos y siniestros
 *     description: Un socio solo ve sus reclamos; tesorería y administración ven todo el padrón.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: status, schema: { type: string, enum: [submitted, verifying, evaluating, approved, rejected, paid, cancelled] } }
 *       - { in: query, name: memberId, schema: { type: string, format: uuid } }
 *       - { in: query, name: coverageId, schema: { type: string, format: uuid } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *     responses:
 *       200: { description: Reclamos paginados con cobertura disponible }
 *       403: { description: Consulta de otro socio }
 *   post:
 *     tags: [Insurance]
 *     summary: Registra un reclamo
 *     description: |
 *       Valida póliza vigente en la fecha del siniestro, versión del plan,
 *       monto solicitado contra la cobertura disponible y beneficiario
 *       opcional. Genera un número `SC-YYYY-NNNNNN` y el primer evento de estado.
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       201: { description: Reclamo registrado }
 *       403: { description: Socio ajeno }
 *       422: { description: Póliza inactiva o monto excedido }
 */
insuranceRouter.get(
  '/claims',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  insuranceController.listClaims,
)

insuranceRouter.post(
  '/claims',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  requireSelfOrPermission('insurance.collect', { memberIdBody: 'memberId' }),
  validateBody(createClaimSchema),
  insuranceController.createClaim,
)

/**
 * @openapi
 * /api/v1/insurance/claims/{claimId}:
 *   get:
 *     tags: [Insurance]
 *     summary: Detalle de un reclamo
 *     description: Incluye historial de estados, documentos y liquidaciones. Acceso propio o administrativo.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: claimId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Reclamo con historial }
 *       403: { description: Reclamo de otro socio }
 *       404: { description: Reclamo inexistente }
 */
insuranceRouter.get(
  '/claims/:claimId',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  requireSelfOrPermission('insurance.collect', { owner: claimOwner }),
  insuranceController.getClaim,
)

/**
 * @openapi
 * /api/v1/insurance/claims/{claimId}/evaluate:
 *   post:
 *     tags: [Insurance]
 *     summary: Avanza la verificación o evaluación del reclamo
 *     description: Requiere `insurance.collect`. Permite submitted→verifying/evaluating y verifying→evaluating.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: claimId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               toStatus: { type: string, enum: [verifying, evaluating] }
 *               note: { type: string }
 *     responses:
 *       200: { description: Estado actualizado }
 *       409: { description: Transición inválida }
 */
insuranceRouter.post(
  '/claims/:claimId/evaluate',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(evaluateClaimSchema),
  insuranceController.evaluateClaim,
)

/**
 * @openapi
 * /api/v1/insurance/claims/{claimId}/advance:
 *   post:
 *     tags: [Insurance]
 *     summary: Avanza el flujo del reclamo
 *     description: Compatibilidad con el contrato; acepta `toStatus` verifying/evaluating/approved. Aprobar exige `approvedAmount`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: claimId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Reclamo avanzado }
 *       409: { description: Transición inválida }
 */
insuranceRouter.post(
  '/claims/:claimId/advance',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(evaluateClaimSchema),
  insuranceController.advanceClaim,
)

/**
 * @openapi
 * /api/v1/insurance/claims/{claimId}/approve:
 *   post:
 *     tags: [Insurance]
 *     summary: Aprueba el monto del reclamo
 *     description: Requiere `insurance.collect` y que el reclamo esté en evaluación. Valida el monto contra la cobertura disponible.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: claimId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [approvedAmount]
 *             properties:
 *               approvedAmount: { type: string }
 *               note: { type: string }
 *     responses:
 *       200: { description: Reclamo aprobado }
 *       422: { description: Monto excede cobertura o solicitud }
 */
insuranceRouter.post(
  '/claims/:claimId/approve',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(approveClaimSchema),
  insuranceController.approveClaim,
)

/**
 * @openapi
 * /api/v1/insurance/claims/{claimId}/reject:
 *   post:
 *     tags: [Insurance]
 *     summary: Rechaza un reclamo
 *     description: Requiere `insurance.collect`. Estado terminal y motivo obligatorio.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: claimId, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string }
 *     responses:
 *       200: { description: Reclamo rechazado }
 *       409: { description: Reclamo no rechazable }
 */
insuranceRouter.post(
  '/claims/:claimId/reject',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(rejectClaimSchema),
  insuranceController.rejectClaim,
)

/**
 * @openapi
 * /api/v1/insurance/claims/{claimId}/deliver:
 *   post:
 *     tags: [Insurance]
 *     summary: Liquida un reclamo aprobado
 *     description: |
 *       Requiere `insurance.collect` e `Idempotency-Key`. En una transacción
 *       atómica valida póliza vigente, cobertura disponible y caja del fondo de
 *       seguro; crea el egreso, el asiento cuadrado (débito egreso / crédito
 *       caja) y la liquidación. El reclamo pasa a `paid`.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: claimId, required: true, schema: { type: string, format: uuid } }
 *       - { in: header, name: Idempotency-Key, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               paidAt: { type: string, format: date }
 *               method: { type: string, enum: [cash, bank_transfer, bank_deposit, card, check, other] }
 *               beneficiaryId: { type: string, format: uuid }
 *               destinationMasked: { type: string }
 *               note: { type: string }
 *     responses:
 *       201: { description: Reclamo liquidado con asiento contable }
 *       200: { description: Reintento idempotente }
 *       409: { description: Reclamo no aprobado }
 *       422: { description: Cobertura o caja insuficiente }
 */
insuranceRouter.post(
  '/claims/:claimId/deliver',
  authenticateJwt,
  requirePermission('insurance.collect'),
  validateBody(deliverClaimSchema),
  insuranceController.deliverClaim,
)

/**
 * @openapi
 * /api/v1/insurance/initial-payments:
 *   get:
 *     tags: [Insurance]
 *     summary: Obligaciones de prima o pago inicial
 *     description: Consulta las obligaciones de prima de las pólizas. Un socio solo ve las propias.
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: memberId, schema: { type: string, format: uuid } }
 *       - { in: query, name: coverageId, schema: { type: string, format: uuid } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20 } }
 *     responses:
 *       200: { description: Obligaciones de prima paginadas }
 *       403: { description: Consulta de otro socio }
 */
insuranceRouter.get(
  '/initial-payments',
  authenticateJwt,
  requireAnyPermission(...INSURANCE_READ),
  insuranceController.listInitialPayments,
)
