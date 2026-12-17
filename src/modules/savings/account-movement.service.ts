import { AppError } from '../../utils/AppError'
import type { AuditContext } from '../audit/audit.context'
import { treasuryService } from '../treasury/treasury.service'
import type { AccountMovementInput } from './savings.schema'
import {
  savingsService,
  type ContributionReceiptDto,
  type VoluntaryWithdrawalMeta,
} from './savings.service'
import type { SavingsAccountType } from './savings.constants'

export type AccountMovementResult = {
  receipt: ContributionReceiptDto
  accountType: SavingsAccountType
  direction: 'deposit' | 'withdrawal'
  valueDate: string
  created: boolean
  withdrawal?: VoluntaryWithdrawalMeta | null
}

function periodFromValueDate(valueDate: string): string {
  return valueDate.slice(0, 7)
}

function movementNote(
  input: AccountMovementInput,
  fallback: string,
): string {
  const note = input.note?.trim()
  return note && note.length >= 3 ? note : fallback
}

/**
 * Fachada única para movimientos de las tres cuentas SEPS del socio.
 *
 * Mantiene las reglas ya implementadas en cada dominio:
 * - certificados: solo depósitos, imputados a la obligación del período;
 * - ahorro ordinario: depósito/retiro con cierre anual y saldo no bloqueado;
 * - fondo voluntario: mínimo, liquidez y garantía de créditos vigentes.
 */
class AccountMovementService {
  async create(
    associationId: string,
    input: AccountMovementInput,
    context: AuditContext,
    idempotencyKey: string | null,
  ): Promise<AccountMovementResult> {
    if (input.accountType === 'contribution_certificate') {
      if (input.direction === 'withdrawal') {
        throw new AppError(
          422,
          'CERTIFICATE_WITHDRAWAL_NOT_ALLOWED',
          'Los Certificados de Aportación son capital social obligatorio y no admiten retiros.',
          [
            {
              field: 'direction',
              message: 'Solo se permiten depósitos sobre los certificados de aportación.',
            },
          ],
        )
      }

      const period = input.period ?? periodFromValueDate(input.valueDate)
      const result = await savingsService.recordContribution(
        associationId,
        {
          memberId: input.memberId,
          period,
          amount: input.amount,
          method: input.method,
          paidAt: input.valueDate,
          externalReference: input.externalReference,
          note: input.note,
          confirmed: true,
          idempotencyKey: input.idempotencyKey,
        },
        context,
        idempotencyKey,
      )

      return {
        receipt: result.receipt,
        accountType: input.accountType,
        direction: input.direction,
        valueDate: input.valueDate,
        created: result.created,
      }
    }

    if (input.accountType === 'voluntary_credit_fund') {
      const payload = {
        memberId: input.memberId,
        amount: input.amount,
        method: input.method,
        occurredAt: input.valueDate,
        externalReference: input.externalReference,
        note: input.note,
        idempotencyKey: input.idempotencyKey,
      }
      let result: { receipt: ContributionReceiptDto; created: boolean }
      let withdrawal: VoluntaryWithdrawalMeta | null = null

      if (input.direction === 'deposit') {
        result = await savingsService.recordVoluntaryDeposit(
          associationId,
          payload,
          context,
          idempotencyKey,
        )
      } else {
        const withdrawalResult = await savingsService.withdrawVoluntaryFund(
          associationId,
          {
            ...payload,
            withdrawalType: input.withdrawalType ?? 'partial',
          },
          context,
          idempotencyKey,
        )
        result = withdrawalResult
        withdrawal = withdrawalResult.withdrawal
      }

      return {
        receipt: result.receipt,
        accountType: input.accountType,
        direction: input.direction,
        valueDate: input.valueDate,
        created: result.created,
        withdrawal,
      }
    }

    const fallback =
      input.direction === 'deposit'
        ? 'Depósito a ahorro ordinario'
        : 'Retiro de ahorro ordinario'

    const result = await treasuryService.recordMovement(
      associationId,
      {
        fund: 'savings',
        type: input.direction,
        amount: input.amount,
        description: movementNote(input, fallback),
        memberId: input.memberId,
        occurredAt: input.valueDate,
        method: input.method,
        externalReference: input.externalReference,
        note: input.note,
        idempotencyKey: input.idempotencyKey,
      },
      context,
      idempotencyKey,
    )

    if (!result.receiptId) {
      throw new AppError(
        500,
        'ACCOUNT_MOVEMENT_RECEIPT_MISSING',
        'El movimiento de ahorro ordinario no generó un comprobante.',
      )
    }

    return {
      receipt: await savingsService.getReceipt(result.receiptId, associationId),
      accountType: input.accountType,
      direction: input.direction,
      valueDate: input.valueDate,
      created: result.created,
    }
  }
}

export const accountMovementService = new AccountMovementService()
