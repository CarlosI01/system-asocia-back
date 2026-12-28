import { Router } from 'express'
import { authenticateJwt } from '../../middlewares/authenticateJwt'
import { requireAnyPermission } from '../../middlewares/requirePermission'
import { validateBody } from '../../middlewares/validateBody'
import { adminExpensesController } from './admin-expenses.controller'
import { createAdminExpenseSchema } from './admin-expenses.schema'

export const adminExpensesRouter = Router()

adminExpensesRouter.get(
  '/',
  authenticateJwt,
  requireAnyPermission(
    'governance.read',
    'governance.manage',
    'fines.read',
    'fines.review',
    'fines.approve',
    'fines.collect',
    'loans.presidency_approve',
    'savings.collect',
    'treasury.read',
  ),
  adminExpensesController.list,
)

adminExpensesRouter.post(
  '/',
  authenticateJwt,
  requireAnyPermission(
    'governance.manage',
    'fines.approve',
    'loans.presidency_approve',
    'savings.collect',
    'treasury.read',
  ),
  validateBody(createAdminExpenseSchema),
  adminExpensesController.create,
)
