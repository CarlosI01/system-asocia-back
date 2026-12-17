import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Separación de cuentas del socio, fondo voluntario para crédito,
 * distribución de rendimientos y trazabilidad contable base.
 *
 * La migración es no destructiva: agrega columnas/tablas, hace backfill de
 * comprobantes existentes y crea catálogo/permisos. No elimina ni reescribe
 * saldos históricos.
 */
export class MemberAccountsProfitDistribution1764200000000
  implements MigrationInterface
{
  name = 'MemberAccountsProfitDistribution1764200000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `ALTER TABLE savings.member_savings_accounts
         ADD COLUMN IF NOT EXISTS account_type varchar(32) NOT NULL
         DEFAULT 'ordinary_savings'`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1
           FROM pg_constraint
           WHERE conname = 'chk_savings_member_account_type'
             AND conrelid = 'savings.member_savings_accounts'::regclass
         ) THEN
           ALTER TABLE savings.member_savings_accounts
             ADD CONSTRAINT chk_savings_member_account_type
             CHECK (
               account_type IN (
                 'contribution_certificate',
                 'ordinary_savings',
                 'voluntary_credit_fund'
               )
             );
         END IF;
       END $$`,
      `ALTER TABLE savings.member_savings_accounts
         ALTER COLUMN plan_id DROP NOT NULL`,
      // La semilla demo creó una cuenta por plan. Para el nuevo modelo se
      // consolida una sola cuenta activa por socio y tipo, reasignando los
      // movimientos y obligaciones a la cuenta canónica. No se borra nada.
      `WITH ranked AS (
         SELECT id, member_id,
                ROW_NUMBER() OVER (
                  PARTITION BY member_id
                  ORDER BY opened_on ASC, id ASC
                ) AS rn
           FROM savings.member_savings_accounts
          WHERE status = 'active' AND closed_on IS NULL
       ),
       canonical AS (
         SELECT member_id, id FROM ranked WHERE rn = 1
       ),
       duplicates AS (
         SELECT account.id, canonical.id AS canonical_id
           FROM savings.member_savings_accounts account
           INNER JOIN canonical ON canonical.member_id = account.member_id
          WHERE account.status = 'active'
            AND account.closed_on IS NULL
            AND account.id <> canonical.id
       )
       UPDATE savings.savings_entries entry
          SET savings_account_id = duplicates.canonical_id
         FROM duplicates
        WHERE entry.savings_account_id = duplicates.id`,
      `WITH ranked AS (
         SELECT id, member_id,
                ROW_NUMBER() OVER (
                  PARTITION BY member_id
                  ORDER BY opened_on ASC, id ASC
                ) AS rn
           FROM savings.member_savings_accounts
          WHERE status = 'active' AND closed_on IS NULL
       ),
       canonical AS (
         SELECT member_id, id FROM ranked WHERE rn = 1
       ),
       duplicates AS (
         SELECT account.id, canonical.id AS canonical_id
           FROM savings.member_savings_accounts account
           INNER JOIN canonical ON canonical.member_id = account.member_id
          WHERE account.status = 'active'
            AND account.closed_on IS NULL
            AND account.id <> canonical.id
       )
       UPDATE savings.contribution_dues due
          SET savings_account_id = duplicates.canonical_id
         FROM duplicates
        WHERE due.savings_account_id = duplicates.id`,
      `WITH ranked AS (
         SELECT id, member_id,
                ROW_NUMBER() OVER (
                  PARTITION BY member_id
                  ORDER BY opened_on ASC, id ASC
                ) AS rn
           FROM savings.member_savings_accounts
          WHERE status = 'active' AND closed_on IS NULL
       ),
       duplicates AS (
         SELECT account.id
           FROM savings.member_savings_accounts account
           INNER JOIN ranked ON ranked.id = account.id
          WHERE account.status = 'active'
            AND account.closed_on IS NULL
            AND ranked.rn > 1
       )
       UPDATE savings.member_savings_accounts account
          SET status = 'closed',
              closed_on = CURRENT_DATE
         FROM duplicates
        WHERE account.id = duplicates.id`,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1
           FROM savings.member_savings_accounts
           WHERE status = 'active' AND closed_on IS NULL
           GROUP BY member_id, account_type
           HAVING COUNT(*) > 1
         ) THEN
           RAISE EXCEPTION
             'Existen cuentas activas duplicadas por socio y tipo. Resuélvelas antes de aplicar la migración.';
         END IF;
       END $$`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_savings_member_account_type_active
         ON savings.member_savings_accounts (member_id, account_type)
         WHERE status = 'active' AND closed_on IS NULL`,
      `CREATE INDEX IF NOT EXISTS idx_savings_member_accounts_type
         ON savings.member_savings_accounts (account_type, status)`,
      `ALTER TABLE savings.savings_entries
         ADD COLUMN IF NOT EXISTS value_date date`,
      `UPDATE savings.savings_entries
          SET value_date = recognized_at::date
        WHERE value_date IS NULL`,
      `ALTER TABLE savings.savings_entries
         ALTER COLUMN value_date SET DEFAULT CURRENT_DATE`,
      `ALTER TABLE savings.savings_entries
         ALTER COLUMN value_date SET NOT NULL`,
      `CREATE INDEX IF NOT EXISTS idx_savings_entries_value_date
         ON savings.savings_entries (value_date)`,
      `DO $$
       BEGIN
         IF to_regclass('core.configuration') IS NULL THEN
           RAISE EXCEPTION
             'Falta core.configuration. Aplica primero la migración 1764100000000-BusinessImprovements.';
         END IF;
       END $$`,
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS monto_minimo_fondo_voluntario
         numeric(18,2) NOT NULL DEFAULT 0`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1
           FROM pg_constraint
           WHERE conname = 'chk_core_configuration_min_voluntario'
             AND conrelid = 'core.configuration'::regclass
         ) THEN
           ALTER TABLE core.configuration
             ADD CONSTRAINT chk_core_configuration_min_voluntario
             CHECK (monto_minimo_fondo_voluntario >= 0);
         END IF;
       END $$`,
      `INSERT INTO finance.ledger_accounts
         (fund_id, parent_account_id, code, name, account_class, normal_side, active)
       SELECT
         f.id,
         NULL,
         v.code,
         v.name,
         v.account_class,
         v.normal_side,
         true
       FROM finance.funds f
       CROSS JOIN (
         VALUES
           ('SAV-CERTIFICATE', 'Certificados de aportación de socios', 'liability', 'credit'),
           ('LOAN-VOLUNTARY', 'Fondo voluntario para crédito de socios', 'liability', 'credit'),
           ('LOAN-PROFIT-DIST', 'Distribución de rendimientos de crédito', 'expense', 'debit')
       ) AS v(code, name, account_class, normal_side)
       WHERE (
           (v.code = 'SAV-CERTIFICATE' AND f.code = 'savings')
           OR (v.code IN ('LOAN-VOLUNTARY', 'LOAN-PROFIT-DIST') AND f.code = 'loan')
         )
         AND NOT EXISTS (
           SELECT 1
           FROM finance.ledger_accounts a
           WHERE a.fund_id = f.id
             AND a.code = v.code
         )`,
      `ALTER TABLE finance.payment_receipts
         ADD COLUMN IF NOT EXISTS medio_pago varchar(16)`,
      `ALTER TABLE finance.payment_receipts
         ADD COLUMN IF NOT EXISTS capital_amount numeric(18,2) NOT NULL DEFAULT 0`,
      `ALTER TABLE finance.payment_receipts
         ADD COLUMN IF NOT EXISTS interest_amount numeric(18,2) NOT NULL DEFAULT 0`,
      `ALTER TABLE finance.payment_receipts
         ADD COLUMN IF NOT EXISTS penalty_amount numeric(18,2) NOT NULL DEFAULT 0`,
      `UPDATE finance.payment_receipts
          SET medio_pago = CASE
            WHEN lower(coalesce(payment_method, '')) IN (
              'bank_transfer',
              'bank_deposit',
              'card',
              'check'
            ) THEN 'TRANSFERENCIA'
            ELSE 'EFECTIVO'
          END
        WHERE medio_pago IS NULL`,
      `ALTER TABLE finance.payment_receipts
         ALTER COLUMN medio_pago SET DEFAULT 'EFECTIVO'`,
      `ALTER TABLE finance.payment_receipts
         ALTER COLUMN medio_pago SET NOT NULL`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1
           FROM pg_constraint
           WHERE conname = 'chk_payment_receipt_medio_pago'
             AND conrelid = 'finance.payment_receipts'::regclass
         ) THEN
           ALTER TABLE finance.payment_receipts
             ADD CONSTRAINT chk_payment_receipt_medio_pago
             CHECK (medio_pago IN ('EFECTIVO', 'TRANSFERENCIA'));
         END IF;
       END $$`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1
           FROM pg_constraint
           WHERE conname = 'chk_payment_receipt_components'
             AND conrelid = 'finance.payment_receipts'::regclass
         ) THEN
           ALTER TABLE finance.payment_receipts
             ADD CONSTRAINT chk_payment_receipt_components
             CHECK (
               capital_amount >= 0
               AND interest_amount >= 0
               AND penalty_amount >= 0
             );
         END IF;
       END $$`,
      `UPDATE finance.payment_receipts r
          SET
            capital_amount = COALESCE(a.capital, 0),
            interest_amount = COALESCE(a.interest, 0),
            penalty_amount = COALESCE(a.penalty, 0)
         FROM (
           SELECT
             receipt_id,
             SUM(principal_component)::numeric(18,2) AS capital,
             SUM(interest_component)::numeric(18,2) AS interest,
             SUM(penalty_component)::numeric(18,2) AS penalty
           FROM finance.payment_allocations
           GROUP BY receipt_id
         ) a
        WHERE a.receipt_id = r.id`,
      `UPDATE finance.payment_receipts
          SET capital_amount = gross_amount
        WHERE capital_amount = 0
          AND interest_amount = 0
          AND penalty_amount = 0
          AND payment_kind IN (
            'savings_deposit',
            'savings_withdrawal',
            'savings_contribution'
          )`,
      `DO $$
       BEGIN
         IF EXISTS (
           SELECT 1
           FROM finance.payment_receipts
           GROUP BY association_id, receipt_number
           HAVING COUNT(*) > 1
         ) THEN
           RAISE EXCEPTION
             'Existen comprobantes duplicados por asociación y número. Resuélvelos antes de crear el índice único.';
         END IF;
       END $$`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_receipts_association_number
         ON finance.payment_receipts (association_id, receipt_number)`,
      `CREATE TABLE IF NOT EXISTS finance.profit_distribution_batches (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         association_id uuid NOT NULL
           REFERENCES core.associations(id) ON DELETE RESTRICT,
         batch_number varchar(30) NOT NULL,
         period_key char(7) NOT NULL,
         period_start date NOT NULL,
         period_end date NOT NULL,
         days_in_period smallint NOT NULL,
         total_amount numeric(18,2) NOT NULL,
         distributed_amount numeric(18,2) NOT NULL DEFAULT 0,
         total_weight numeric(24,4) NOT NULL DEFAULT 0,
         status varchar(20) NOT NULL DEFAULT 'posted',
         notes text,
         journal_entry_id uuid
           REFERENCES finance.journal_entries(id) ON DELETE RESTRICT,
         created_by uuid
           REFERENCES auth.users(id) ON DELETE RESTRICT,
         posted_by uuid
           REFERENCES auth.users(id) ON DELETE RESTRICT,
         idempotency_key_hmac char(64),
         created_at timestamptz NOT NULL DEFAULT now(),
         posted_at timestamptz,
         CONSTRAINT uq_profit_batch_number
           UNIQUE (association_id, batch_number),
         CONSTRAINT uq_profit_batch_period
           UNIQUE (association_id, period_key),
         CONSTRAINT chk_profit_period
           CHECK (period_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
         CONSTRAINT chk_profit_dates
           CHECK (period_start <= period_end),
         CONSTRAINT chk_profit_days
           CHECK (days_in_period > 0),
         CONSTRAINT chk_profit_total
           CHECK (total_amount > 0),
         CONSTRAINT chk_profit_distributed
           CHECK (distributed_amount >= 0 AND distributed_amount <= total_amount),
         CONSTRAINT chk_profit_weight
           CHECK (total_weight >= 0),
         CONSTRAINT chk_profit_status
           CHECK (status IN ('posted', 'reversed'))
       )`,
      `CREATE TABLE IF NOT EXISTS finance.profit_distribution_allocations (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         batch_id uuid NOT NULL
           REFERENCES finance.profit_distribution_batches(id) ON DELETE RESTRICT,
         member_id uuid NOT NULL
           REFERENCES core.members(id) ON DELETE RESTRICT,
         savings_account_id uuid NOT NULL
           REFERENCES savings.member_savings_accounts(id) ON DELETE RESTRICT,
         weighted_balance numeric(24,4) NOT NULL,
         average_balance numeric(18,2) NOT NULL,
         weight_ratio numeric(18,8) NOT NULL,
         allocated_amount numeric(18,2) NOT NULL,
         receipt_id uuid
           REFERENCES finance.payment_receipts(id) ON DELETE RESTRICT,
         journal_line_id uuid
           REFERENCES finance.journal_lines(id) ON DELETE RESTRICT,
         savings_entry_id uuid
           REFERENCES savings.savings_entries(id) ON DELETE RESTRICT,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT uq_profit_allocation_member
           UNIQUE (batch_id, member_id),
         CONSTRAINT uq_profit_allocation_receipt
           UNIQUE (receipt_id),
         CONSTRAINT uq_profit_allocation_entry
           UNIQUE (savings_entry_id),
         CONSTRAINT chk_profit_allocation_weight
           CHECK (weighted_balance >= 0),
         CONSTRAINT chk_profit_allocation_average
           CHECK (average_balance >= 0),
         CONSTRAINT chk_profit_allocation_ratio
           CHECK (weight_ratio >= 0),
         CONSTRAINT chk_profit_allocation_amount
           CHECK (allocated_amount > 0)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_profit_batches_period
         ON finance.profit_distribution_batches (association_id, period_key)`,
      `CREATE INDEX IF NOT EXISTS idx_profit_allocations_member
         ON finance.profit_distribution_allocations (member_id, created_at)`,
      `INSERT INTO auth.permissions (code, description)
       SELECT v.code, v.description
       FROM (
         VALUES
           ('members.read', 'Consulta del padrón y fichas de socios en modo lectura.'),
           ('fines.read', 'Consulta de multas y pagos en modo lectura.'),
           ('credit.profit_distribute', 'Distribución de rendimientos del fondo voluntario de crédito.')
       ) AS v(code, description)
       WHERE NOT EXISTS (
         SELECT 1 FROM auth.permissions p WHERE p.code = v.code
       )`,
      `INSERT INTO auth.roles (code, display_name, description, is_system)
       SELECT
         'auditor_contador',
         'Auditor contador / Junta de Vigilancia',
         'Consulta de movimientos, balances y reportes sin permisos de edición.',
         true
       WHERE NOT EXISTS (
         SELECT 1 FROM auth.roles r WHERE r.code = 'auditor_contador'
       )`,
      `INSERT INTO auth.role_permissions (role_id, permission_id, assigned_at)
       SELECT r.id, p.id, now()
       FROM auth.roles r
       CROSS JOIN auth.permissions p
       WHERE r.code = 'auditor_contador'
         AND p.code IN (
           'members.read',
           'savings.read',
           'loans.read',
           'insurance.read',
           'treasury.read',
           'governance.read',
           'fines.read',
           'reports.view'
         )
       ON CONFLICT DO NOTHING`,
      `INSERT INTO auth.role_permissions (role_id, permission_id, assigned_at)
       SELECT r.id, p.id, now()
       FROM auth.roles r
       CROSS JOIN auth.permissions p
       WHERE r.code = 'admin'
         AND p.code IN (
           'members.read',
           'savings.read',
           'savings.collect',
           'treasury.read',
           'credit.profit_distribute'
         )
       ON CONFLICT DO NOTHING`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `DROP TABLE IF EXISTS finance.profit_distribution_allocations`,
      `DROP TABLE IF EXISTS finance.profit_distribution_batches`,
      `DROP INDEX IF EXISTS finance.uq_payment_receipts_association_number`,
      `ALTER TABLE finance.payment_receipts
         DROP CONSTRAINT IF EXISTS chk_payment_receipt_components`,
      `ALTER TABLE finance.payment_receipts
         DROP CONSTRAINT IF EXISTS chk_payment_receipt_medio_pago`,
      `ALTER TABLE finance.payment_receipts
         DROP COLUMN IF EXISTS penalty_amount`,
      `ALTER TABLE finance.payment_receipts
         DROP COLUMN IF EXISTS interest_amount`,
      `ALTER TABLE finance.payment_receipts
         DROP COLUMN IF EXISTS capital_amount`,
      `ALTER TABLE finance.payment_receipts
         DROP COLUMN IF EXISTS medio_pago`,
      `ALTER TABLE core.configuration
         DROP CONSTRAINT IF EXISTS chk_core_configuration_min_voluntario`,
      `ALTER TABLE core.configuration
         DROP COLUMN IF EXISTS monto_minimo_fondo_voluntario`,
      `DROP INDEX IF EXISTS savings.idx_savings_entries_value_date`,
      `ALTER TABLE savings.savings_entries
         DROP COLUMN IF EXISTS value_date`,
      `DROP INDEX IF EXISTS savings.idx_savings_member_accounts_type`,
      `DROP INDEX IF EXISTS savings.uq_savings_member_account_type_active`,
      `ALTER TABLE savings.member_savings_accounts
         DROP CONSTRAINT IF EXISTS chk_savings_member_account_type`,
      `ALTER TABLE savings.member_savings_accounts
         DROP COLUMN IF EXISTS account_type`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }
}
