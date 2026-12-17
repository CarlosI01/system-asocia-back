import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requirePermission } from '../../middlewares/requirePermission'
import { validateBody } from '../../middlewares/validateBody'
import { treasuryController } from './treasury.controller'
import { createTreasuryMovementSchema } from './treasury.schema'

/**
 * @openapi
 * /api/v1/funds:
 *   get:
 *     tags: [Treasury]
 *     summary: Fondos, caja y saldos contables
 *     description: |
 *       Requiere `treasury.read`. Devuelve los cuatro fondos (`savings`,
 *       `insurance`, `loan`, `fine`) con saldo de caja, neto contable, cuentas
 *       del libro mayor y, en ahorro, el pasivo por saldos de socios.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200: { description: Fondos y totales de tesorería }
 *       401: { description: Token ausente, inválido o sesión revocada }
 *       403: { description: Permiso insuficiente }
 */
export const fundsRouter = Router()

fundsRouter.get(
  '/',
  authenticateJwt,
  requirePermission('treasury.read'),
  treasuryController.listFunds,
)

/**
 * @openapi
 * /api/v1/funds/{fund}/movements:
 *   get:
 *     tags: [Treasury]
 *     summary: Movimientos del libro mayor de un fondo
 *     description: |
 *       Requiere `treasury.read`. Lista asientos paginados del fondo con sus
 *       líneas, efecto sobre caja y resumen de ingresos/egresos del rango.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: fund
 *         required: true
 *         schema: { type: string, enum: [savings, insurance, loan, fine] }
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: sourceType
 *         schema: { type: string, example: savings_contribution }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *     responses:
 *       200: { description: Movimientos del fondo }
 *       403: { description: Permiso insuficiente }
 *       404: { description: Fondo inexistente }
 */
fundsRouter.get(
  '/:fund/movements',
  authenticateJwt,
  requirePermission('treasury.read'),
  treasuryController.fundMovements,
)

/**
 * @openapi
 * /api/v1/treasury/summary:
 *   get:
 *     tags: [Treasury]
 *     summary: Resumen y conciliación de tesorería por fondo
 *     description: |
 *       Requiere `treasury.read`. Calcula saldo inicial, ingresos, egresos y
 *       saldo final del período para cada fondo, además del pasivo de ahorro de
 *       socios y el estado de cierre de período si existe.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: period
 *         schema: { type: string, example: '2026-11' }
 *     responses:
 *       200: { description: Resumen de tesorería }
 *       403: { description: Permiso insuficiente }
 *       422: { description: Período inválido }
 */
export const treasuryRouter = Router()

treasuryRouter.get(
  '/summary',
  authenticateJwt,
  requirePermission('treasury.read'),
  treasuryController.summary,
)

/**
 * @openapi
 * /api/v1/treasury/movements:
 *   post:
 *     tags: [Treasury]
 *     summary: Registrar un movimiento de tesorería
 *     description: |
 *       Requiere `savings.collect` y `treasury.read` (administrador o
 *       tesorero). Registra depósitos, retiros, ingresos o egresos en una
 *       transacción: asiento del libro mayor, movimiento de caja y, si hay
 *       `memberId`, movimiento de ahorro y comprobante. Valida montos positivos,
 *       período abierto y saldos suficientes antes de escribir. Acepta
 *       `Idempotency-Key`.
 *
 *       Semántica:
 *       - `deposit`/`income`: ingreso al fondo.
 *       - `withdrawal`/`expense`: egreso del fondo.
 *       - `deposit` y `withdrawal` con `memberId` afectan el saldo del socio en
 *         el fondo `savings`; `income`/`expense` no admiten `memberId`.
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
 *             required: [fund, type, amount, description]
 *             properties:
 *               fund: { type: string, enum: [savings, insurance, loan, fine] }
 *               type: { type: string, enum: [deposit, withdrawal, income, expense] }
 *               amount: { type: string, example: '100.00' }
 *               description: { type: string, minLength: 3, maxLength: 500 }
 *               memberId: { type: string, format: uuid }
 *               occurredAt: { type: string, format: date }
 *               method: { type: string, enum: [cash, bank_transfer, bank_deposit, card, check, other], default: cash }
 *               externalReference: { type: string, maxLength: 120 }
 *               note: { type: string, maxLength: 1000 }
 *     responses:
 *       201: { description: Movimiento y asiento creados }
 *       200: { description: Reintento idempotente; devuelve el mismo asiento }
 *       403: { description: Permiso insuficiente }
 *       404: { description: Fondo o socio inexistente }
 *       409: { description: Período cerrado, fondo inactivo o idempotencia }
 *       422: { description: Monto inválido o saldo insuficiente }
 */
treasuryRouter.post(
  '/movements',
  authenticateJwt,
  requirePermission('savings.collect', 'treasury.read'),
  validateBody(createTreasuryMovementSchema),
  treasuryController.createMovement,
)

/**
 * @openapi
 * /api/v1/ledger/entries:
 *   get:
 *     tags: [Ledger]
 *     summary: Libro mayor general
 *     description: |
 *       Requiere `treasury.read` (perfil administrativo, tesorería o
 *       fiscalización). Lista asientos de todos los fondos con filtros por
 *       fondo, fechas, tipo de origen, socio y código de cuenta. Incluye líneas,
 *       débitos y créditos.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: fund
 *         schema: { type: string, enum: [savings, insurance, loan, fine] }
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: sourceType
 *         schema: { type: string }
 *       - in: query
 *         name: memberId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: accountCode
 *         schema: { type: string, example: SAV-CASH }
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [bookedOn:asc, bookedOn:desc], default: bookedOn:desc }
 *       - in: query
 *         name: page
 *         schema: { type: integer, minimum: 1, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *     responses:
 *       200: { description: Asientos del libro mayor }
 *       403: { description: Permiso insuficiente }
 *       422: { description: Filtros inválidos }
 */
export const ledgerRouter = Router()

ledgerRouter.get(
  '/entries',
  authenticateJwt,
  requirePermission('treasury.read'),
  treasuryController.listLedger,
)

/**
 * @openapi
 * /api/v1/ledger/entries/{entryId}:
 *   get:
 *     tags: [Ledger]
 *     summary: Detalle de un asiento del libro mayor
 *     description: Requiere `treasury.read`. Devuelve el asiento con todas sus líneas.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: entryId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200: { description: Asiento y líneas }
 *       403: { description: Permiso insuficiente }
 *       404: { description: Asiento inexistente }
 */
ledgerRouter.get(
  '/entries/:entryId',
  authenticateJwt,
  requirePermission('treasury.read'),
  treasuryController.getLedgerEntry,
)
