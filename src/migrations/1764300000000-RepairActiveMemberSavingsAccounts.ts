import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Reparación idempotente de la consolidación de cuentas de ahorro.
 *
 * La primera versión de `MemberAccountsProfitDistribution1764200000000` pudo
 * cerrar también la cuenta canónica cuando un socio tenía varias cuentas por
 * plan. Esta migración deja exactamente una cuenta activa por socio, eligiendo
 * la que conserva los movimientos y obligaciones. No borra ni mueve saldos.
 */
export class RepairActiveMemberSavingsAccounts1764300000000
  implements MigrationInterface
{
  name = 'RepairActiveMemberSavingsAccounts1764300000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      WITH candidates AS (
        SELECT account.id,
               account.member_id,
               ROW_NUMBER() OVER (
                 PARTITION BY account.member_id
                 ORDER BY
                   (SELECT COUNT(*) FROM savings.savings_entries entry
                     WHERE entry.savings_account_id = account.id) DESC,
                   (SELECT COUNT(*) FROM savings.contribution_dues due
                     WHERE due.savings_account_id = account.id) DESC,
                   account.id ASC
               ) AS rn
          FROM savings.member_savings_accounts account
         WHERE account.status = 'closed'
           AND NOT EXISTS (
             SELECT 1
               FROM savings.member_savings_accounts active
              WHERE active.member_id = account.member_id
                AND active.status = 'active'
                AND active.closed_on IS NULL
           )
      )
      UPDATE savings.member_savings_accounts account
         SET status = 'active',
             closed_on = NULL
        FROM candidates
       WHERE candidates.rn = 1
         AND account.id = candidates.id
    `)
  }

  public async down(): Promise<void> {
    // La reparación conserva datos; no se revierte automáticamente.
  }
}
