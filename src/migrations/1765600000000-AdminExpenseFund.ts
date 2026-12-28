import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Gasto administrativo por ahorro mensual y Fondo de Gastos Administrativos.
 *
 * - `core.configuration.monto_gasto_administrativo_ahorro_mensual`: monto fijo
 *   configurable que se descuenta de cada pago de Ahorro Mensual (inicial 1.00).
 * - `finance.admin_expense_movements`: egresos registrados desde Gerencia con
 *   fecha, concepto, monto, responsable y observación, respaldados por asiento
 *   contable contra SAV-INCOME / SAV-CASH.
 */
export class AdminExpenseFund1765600000000 implements MigrationInterface {
  name = 'AdminExpenseFund1765600000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS monto_gasto_administrativo_ahorro_mensual
           numeric(18,2) NOT NULL DEFAULT 1.00`,
    )
    await queryRunner.query(
      `UPDATE core.configuration
          SET monto_gasto_administrativo_ahorro_mensual = 1.00
        WHERE monto_gasto_administrativo_ahorro_mensual IS NULL`,
    )

    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS finance.admin_expense_movements (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         association_id uuid NOT NULL REFERENCES core.associations(id) ON DELETE CASCADE,
         fund_id uuid NOT NULL REFERENCES finance.funds(id),
         journal_entry_id uuid REFERENCES finance.journal_entries(id) ON DELETE SET NULL,
         expense_date date NOT NULL,
         concept text NOT NULL,
         amount numeric(18,2) NOT NULL,
         responsible varchar(180) NOT NULL,
         note text,
         created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT chk_admin_expense_amount_positive CHECK (amount > 0),
         CONSTRAINT chk_admin_expense_concept CHECK (char_length(trim(concept)) >= 3),
         CONSTRAINT chk_admin_expense_responsible CHECK (char_length(trim(responsible)) >= 2)
       )`,
    )
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_admin_expense_movements_association_date
         ON finance.admin_expense_movements (association_id, expense_date DESC, created_at DESC)`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS finance.admin_expense_movements`)
    await queryRunner.query(
      `ALTER TABLE core.configuration
         DROP COLUMN IF EXISTS monto_gasto_administrativo_ahorro_mensual`,
    )
  }
}
