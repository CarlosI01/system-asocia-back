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
import { savingsController } from './savings.controller'
import {
  accountMovementSchema,
  createContributionSchema,
  createSavingsWithdrawalSchema,
  createVoluntaryDepositSchema,
  createVoluntaryWithdrawalSchema,
  reverseContributionSchema,
} from './savings.schema'
import { savingsService } from './savings.service'

export const savingsRouter = Router()

function receiptOwner(req: Request): Promise<{ memberId: string }> {
  return savingsService
    .receiptMemberId(req.params.contributionId ?? '', associationIdFrom(req))
    .then((memberId) => ({ memberId }))
}

/**
 * @openapi
 * /api/v1/savings/obligations:
 *   get:
 *     tags: [Savings]
 *     summary: Obligaciones de aportación por período
 *     description: |
 *       Requiere `savings.read` o `treasury.read`. Un socio solo puede
 *       consultar sus propias obligaciones; tesorería, administración y
 *       fiscalización pueden filtrar por `memberId` o listar todo el padrón.
 *       El período por defecto es el mes actual.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: period
 *         schema: { type: string, example: '2026-11' }
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [pending, partial, paid, overdue, waived, cancelled] }
 *       - in: query
 *         name: memberId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: search
 *         description: Busca por nombre/apellidos, código de socio o identificación, sin distinguir mayúsculas ni acentos.
 *         schema: { type: string, maxLength: 160, example: 'AS-005' }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *     responses:
 *       200: { description: Obligaciones, metadatos y resumen del período }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Permiso insuficiente o consulta de otro socio }
 *       422: { description: Parámetros inválidos }
 */
savingsRouter.get(
  '/obligations',
  authenticateJwt,
  requireAnyPermission('savings.read', 'treasury.read'),
  savingsController.listObligations,
)

/**
 * @openapi
 * /api/v1/savings/account-movements:
 *   post:
 *     tags: [Savings]
 *     summary: Registrar un movimiento unificado de las cuentas SEPS del socio
 *     description: |
 *       Requiere `savings.collect`. Selecciona la cuenta contable del socio y
 *       aplica sus reglas específicas:
 *
 *       - `contribution_certificate`: solo depósitos; se imputan a la obligación
 *         del período y actualizan el pendiente.
 *       - `ordinary_savings`: depósitos y retiros; el retiro solo se permite en
 *         el mes de cierre anual y sobre el saldo no bloqueado.
 *       - `voluntary_credit_fund`: depósitos y retiros; valida mínimo, liquidez
 *         de caja y fondos bloqueados por créditos vigentes.
 *
 *       Todos los movimientos generan un comprobante secuencial
 *       `COM-YYYY-NNNNNN`, conservan la fecha valor y aceptan
 *       `Idempotency-Key`. El rol auditor contable recibe `403`.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         schema: { type: string, minLength: 8, maxLength: 200 }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [memberId, accountType, direction, amount, method, valueDate]
 *             properties:
 *               memberId: { type: string, format: uuid }
 *               accountType:
 *                 type: string
 *                 enum: [contribution_certificate, ordinary_savings, voluntary_credit_fund]
 *               direction: { type: string, enum: [deposit, withdrawal] }
 *               amount: { type: string, example: '100.00' }
 *               method: { type: string, enum: [cash, bank_transfer] }
 *               valueDate: { type: string, format: date }
 *               period: { type: string, example: '2026-12' }
 *               externalReference: { type: string, maxLength: 120 }
 *               note: { type: string, maxLength: 1000 }
 *               withdrawalType:
 *                 type: string
 *                 enum: [partial, closing]
 *                 description: Solo para retiros del fondo voluntario. `closing` es liquidación total por renuncia.
 *     responses:
 *       201: { description: Movimiento registrado y comprobante COM generado }
 *       200: { description: Reintento idempotente }
 *       403: { description: Permiso insuficiente o rol auditor }
 *       404: { description: Socio, fondo o cuenta inexistente }
 *       409: { description: Período cerrado, estado de socio no permitido o idempotencia }
 *       422: { description: Regla de la cuenta incumplida (retiro de certificados, saldo, liquidez o mínimo) }
 */
savingsRouter.post(
  '/account-movements',
  authenticateJwt,
  requirePermission('savings.collect'),
  validateBody(accountMovementSchema),
  savingsController.createAccountMovement,
)

/**
 * @openapi
 * /api/v1/savings/contributions:
 *   post:
 *     tags: [Savings]
 *     summary: Registrar una aportación al fondo de ahorro
 *     description: |
 *       Requiere `savings.collect`. El servidor calcula el saldo pendiente del
 *       período y rechaza montos superiores. Dentro de una transacción crea la
 *       obligación si no existe, el asiento del libro mayor, el comprobante, la
 *       imputación del pago y el movimiento de ahorro. Acepta `Idempotency-Key`.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         schema: { type: string, minLength: 8, maxLength: 200 }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [memberId, period, amount]
 *             properties:
 *               memberId: { type: string, format: uuid }
 *               period: { type: string, example: '2026-11' }
 *               amount: { type: string, example: '25.00' }
 *               method: { type: string, enum: [cash, bank_transfer, bank_deposit, card, check, other], default: cash }
 *               paidAt: { type: string, format: date }
 *               externalReference: { type: string, maxLength: 120 }
 *               note: { type: string, maxLength: 1000 }
 *     responses:
 *       201: { description: Comprobante de aportación creado }
 *       200: { description: Reintento idempotente; devuelve el mismo comprobante }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Permiso insuficiente }
 *       404: { description: Socio o fondo inexistente }
 *       409: { description: Período cerrado, obligación no pagable o idempotencia }
 *       422: { description: Monto inválido o superior al pendiente }
 */
savingsRouter.post(
  '/contributions',
  authenticateJwt,
  requirePermission('savings.collect'),
  validateBody(createContributionSchema),
  savingsController.recordContribution,
)

/**
 * @openapi
 * /api/v1/savings/contributions/{contributionId}/confirm:
 *   patch:
 *     tags: [Savings]
 *     summary: Confirmar una aportación registrada como pendiente
 *     description: |
 *       Requiere `savings.collect`. Cambia el comprobante de
 *       `pending_verification` a `confirmed`. Es idempotente.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: contributionId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Comprobante confirmado }
 *       403: { description: Permiso insuficiente }
 *       404: { description: Comprobante inexistente }
 *       409: { description: El comprobante no admite confirmación }
 */
savingsRouter.patch(
  '/contributions/:contributionId/confirm',
  authenticateJwt,
  requirePermission('savings.collect'),
  savingsController.confirmContribution,
)

/**
 * @openapi
 * /api/v1/savings/withdrawals:
 *   post:
 *     tags: [Savings]
 *     summary: Retirar ahorros de un socio
 *     description: |
 *       Requiere `savings.collect`. Solo permite retiros durante el mes de
 *       cierre anual configurado (por defecto diciembre). Fuera de ese mes
 *       responde `422 SAVINGS_WITHDRAWAL_OUTSIDE_ANNUAL_CLOSE` y el saldo
 *       permanece guardado sin penalización para el siguiente período.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         schema: { type: string, minLength: 8, maxLength: 200 }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [memberId, amount]
 *             properties:
 *               memberId: { type: string, format: uuid }
 *               amount: { type: string, example: '100.00' }
 *               method: { type: string, enum: [cash, bank_transfer, bank_deposit, card, check, other], default: cash }
 *               occurredAt: { type: string, format: date }
 *               externalReference: { type: string, maxLength: 120 }
 *               note: { type: string, maxLength: 1000 }
 *     responses:
 *       201: { description: Retiro registrado }
 *       200: { description: Reintento idempotente }
 *       403: { description: Permiso insuficiente }
 *       404: { description: Socio inexistente }
 *       409: { description: Período cerrado o idempotencia }
 *       422: { description: Fuera del cierre anual o saldo insuficiente }
 */
savingsRouter.post(
  '/withdrawals',
  authenticateJwt,
  requirePermission('savings.collect'),
  validateBody(createSavingsWithdrawalSchema),
  savingsController.withdraw,
)

/**
 * @openapi
 * /api/v1/savings/voluntary-fund:
 *   get:
 *     tags: [Savings]
 *     summary: Saldos del Fondo Voluntario para Crédito por socio
 *     description: |
 *       Requiere `treasury.read` o `savings.collect`. Devuelve el saldo, el
 *       monto bloqueado como garantía de créditos activos y el disponible.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200: { description: Saldos y resumen del fondo voluntario }
 *       403: { description: Permiso insuficiente }
 */
savingsRouter.get(
  '/voluntary-fund',
  authenticateJwt,
  requireAnyPermission('treasury.read', 'savings.collect'),
  savingsController.listVoluntaryFund,
)

/**
 * @openapi
 * /api/v1/savings/voluntary-deposits:
 *   post:
 *     tags: [Savings]
 *     summary: Registrar un depósito al Fondo Voluntario para Crédito
 *     description: |
 *       Requiere `savings.collect`. Valida el monto mínimo configurado, registra
 *       la fecha exacta del depósito, genera comprobante secuencial y acredita
 *       el fondo voluntario del socio.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         schema: { type: string, minLength: 8, maxLength: 200 }
 *     responses:
 *       201: { description: Comprobante de depósito voluntario }
 *       200: { description: Reintento idempotente }
 *       403: { description: Permiso insuficiente }
 *       422: { description: Monto inferior al mínimo o inválido }
 */
savingsRouter.post(
  '/voluntary-deposits',
  authenticateJwt,
  requirePermission('savings.collect'),
  validateBody(createVoluntaryDepositSchema),
  savingsController.recordVoluntaryDeposit,
)

/**
 * @openapi
 * /api/v1/savings/voluntary-withdrawals:
 *   post:
 *     tags: [Savings]
 *     summary: Retirar del Fondo Voluntario para Crédito
 *     description: |
 *       Requiere `savings.collect`. Se ejecuta en una transacción atómica:
 *
 *       - Valida monto > $0.00 y <= saldo disponible
 *         `(capital + rendimientos) - retiros - bloqueo por garantías`.
 *       - El saldo bloqueado por crédito propio o por garantía de otro socio
 *         nunca puede retirarse.
 *       - Retiro parcial (`withdrawalType=partial`): socio en estado `active`.
 *       - Retiro de cierre/liquidación (`withdrawalType=closing`): socio activo
 *         o `withdrawn` (renuncia), sin bloqueo y por el 100% del disponible,
 *         con motivo obligatorio; queda marcado como liquidación por renuncia.
 *       - Valida liquidez de la caja del fondo antes de registrar el egreso.
 *       - Registra asiento contable, movimiento `voluntary_withdrawal`, fecha,
 *         hora, usuario autorizador, forma de entrega, referencia y comprobante.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: header
 *         name: Idempotency-Key
 *         schema: { type: string, minLength: 8, maxLength: 200 }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [memberId, amount]
 *             properties:
 *               memberId: { type: string, format: uuid }
 *               amount: { type: string, example: '100.00' }
 *               method: { type: string, enum: [cash, bank_transfer], default: cash }
 *               withdrawalType: { type: string, enum: [partial, closing], default: partial }
 *               occurredAt: { type: string, format: date }
 *               externalReference: { type: string, maxLength: 120, description: Obligatorio para transferencias. }
 *               note: { type: string, maxLength: 1000, description: Obligatorio para retiros de cierre. }
 *     responses:
 *       201: { description: Comprobante de retiro voluntario y saldos resultantes }
 *       200: { description: Reintento idempotente }
 *       403: { description: Permiso insuficiente }
 *       409: { description: Estado del socio no permite el retiro, bloqueo en liquidación o período cerrado }
 *       422: { description: Saldo disponible, liquidez insuficiente o regla de cierre incumplida }
 */
savingsRouter.post(
  '/voluntary-withdrawals',
  authenticateJwt,
  requirePermission('savings.collect'),
  validateBody(createVoluntaryWithdrawalSchema),
  savingsController.withdrawVoluntaryFund,
)

/**
 * @openapi
 * /api/v1/savings/contributions/{contributionId}/receipt:
 *   get:
 *     tags: [Savings]
 *     summary: Comprobante de una aportación
 *     description: |
 *       Requiere acceso al propio socio o `treasury.read`. Devuelve el
 *       comprobante con la obligación, la imputación y el asiento contable.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: contributionId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Comprobante }
 *       403: { description: Comprobante de otro socio sin permiso }
 *       404: { description: Comprobante inexistente }
 */
savingsRouter.get(
  '/contributions/:contributionId/receipt',
  authenticateJwt,
  requireAnyPermission('savings.read', 'member.own', 'treasury.read'),
  requireSelfOrPermission('treasury.read', { owner: receiptOwner }),
  savingsController.getReceipt,
)

/**
 * @openapi
 * /api/v1/savings/contributions/{contributionId}/reverse:
 *   post:
 *     tags: [Savings]
 *     summary: Revertir una aportación con asiento de reverso
 *     description: |
 *       Requiere `savings.collect` (administrador o tesorero). No borra el
 *       comprobante original: lo marca `reversed`, crea un asiento de reverso
 *       con líneas invertidas, registra el movimiento negativo de ahorro y
 *       devuelve el saldo pendiente de la obligación. Valida caja y saldo del
 *       socio antes de revertir.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: contributionId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [reason]
 *             properties:
 *               reason: { type: string, minLength: 3, maxLength: 500 }
 *               reversedAt: { type: string, format: date }
 *     responses:
 *       200: { description: Comprobante revertido }
 *       403: { description: Permiso insuficiente }
 *       404: { description: Comprobante inexistente }
 *       409: { description: Ya revertido, no confirmado o período cerrado }
 *       422: { description: Saldo de caja o del socio insuficiente }
 */
savingsRouter.post(
  '/contributions/:contributionId/reverse',
  authenticateJwt,
  requirePermission('savings.collect'),
  validateBody(reverseContributionSchema),
  savingsController.reverseContribution,
)

/**
 * @openapi
 * /api/v1/savings/members/{memberId}:
 *   get:
 *     tags: [Savings]
 *     summary: Saldo y situación de ahorro de un socio
 *     description: |
 *       Requiere acceso al propio socio o `treasury.read`. Devuelve plan activo,
 *       cuentas, saldo, totales de aportaciones/retiros y resumen de
 *       obligaciones.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: memberId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Situación de ahorro del socio }
 *       403: { description: Consulta de otro socio sin permiso }
 *       404: { description: Socio inexistente }
 */
savingsRouter.get(
  '/members/:memberId',
  authenticateJwt,
  requireAnyPermission('savings.read', 'member.own', 'treasury.read'),
  requireSelfOrPermission('treasury.read', { memberIdParam: 'memberId' }),
  savingsController.getMemberSavings,
)

/**
 * @openapi
 * /api/v1/savings/members/{memberId}/statement:
 *   get:
 *     tags: [Savings]
 *     summary: Extracto de movimientos de ahorro del socio
 *     description: |
 *       Requiere acceso al propio socio o `treasury.read`. Devuelve movimientos
 *       paginados con saldo acumulado, asiento contable y comprobante, más
 *       saldo inicial, créditos, débitos y saldo final del rango.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: memberId
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: type
 *         schema: { type: string, example: contribution }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *     responses:
 *       200: { description: Extracto del socio }
 *       403: { description: Consulta de otro socio sin permiso }
 *       404: { description: Socio inexistente }
 */
savingsRouter.get(
  '/members/:memberId/statement',
  authenticateJwt,
  requireAnyPermission('savings.read', 'member.own', 'treasury.read'),
  requireSelfOrPermission('treasury.read', { memberIdParam: 'memberId' }),
  savingsController.getStatement,
)
