import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Módulo de Socios — Aportación Inicial (pago único).
 *
 * Crea de forma aditiva la tabla que guarda el pago único registrado en el alta
 * del socio, con el desglose fijo entre Aportación neta y Seguro de Desgravamen.
 * No modifica ni elimina registros existentes de socios.
 */
export class MemberInitialContribution1764700000000 implements MigrationInterface {
  name = 'MemberInitialContribution1764700000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `CREATE TABLE IF NOT EXISTS finance.member_initial_contributions (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         association_id uuid NOT NULL REFERENCES core.associations(id) ON DELETE RESTRICT,
         member_id uuid NOT NULL REFERENCES core.members(id) ON DELETE RESTRICT,
         receipt_id uuid NULL REFERENCES finance.payment_receipts(id) ON DELETE SET NULL,
         receipt_number varchar(40) NOT NULL,
         payment_date date NOT NULL,
         total_amount numeric(18, 2) NOT NULL,
         insurance_amount numeric(18, 2) NOT NULL,
         net_amount numeric(18, 2) NOT NULL,
         payment_method varchar(24) NOT NULL,
         external_reference varchar(120) NULL,
         created_by uuid NULL,
         created_at timestamptz NOT NULL DEFAULT now()
       )`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1
             FROM pg_constraint
            WHERE conname = 'uq_member_initial_contributions_member'
              AND conrelid = 'finance.member_initial_contributions'::regclass
         ) THEN
           ALTER TABLE finance.member_initial_contributions
             ADD CONSTRAINT uq_member_initial_contributions_member UNIQUE (member_id);
         END IF;
         IF NOT EXISTS (
           SELECT 1
             FROM pg_constraint
            WHERE conname = 'uq_member_initial_contributions_receipt'
              AND conrelid = 'finance.member_initial_contributions'::regclass
         ) THEN
           ALTER TABLE finance.member_initial_contributions
             ADD CONSTRAINT uq_member_initial_contributions_receipt UNIQUE (receipt_number);
         END IF;
         IF NOT EXISTS (
           SELECT 1
             FROM pg_constraint
            WHERE conname = 'chk_member_initial_contributions_amounts'
              AND conrelid = 'finance.member_initial_contributions'::regclass
         ) THEN
           ALTER TABLE finance.member_initial_contributions
             ADD CONSTRAINT chk_member_initial_contributions_amounts CHECK (
               total_amount > 0
               AND insurance_amount >= 0
               AND net_amount >= 0
               AND net_amount = total_amount - insurance_amount
             );
         END IF;
       END $$`,
      `CREATE INDEX IF NOT EXISTS idx_member_initial_contributions_association
         ON finance.member_initial_contributions (association_id)`,
      `CREATE INDEX IF NOT EXISTS idx_member_initial_contributions_receipt
         ON finance.member_initial_contributions (receipt_id)`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS finance.member_initial_contributions')
  }
}
