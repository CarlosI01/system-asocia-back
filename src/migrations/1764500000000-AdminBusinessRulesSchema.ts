import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Reglas de negocio del Panel Administrativo (fase directiva):
 * - parámetros institucionales configurables;
 * - nuevos estados de crédito y de membresía;
 * - checklist documental y decisiones por nivel;
 * - prórrogas de cuotas;
 * - asistencia con sustituto/justificación/multa;
 * - liquidación de haberes por baja de socio.
 *
 * Migración no destructiva: agrega columnas/tablas/índices y valores nuevos a
 * enums existentes. El backfill de estados y el seed de productos se ejecuta en
 * la migración siguiente para poder usar los nuevos valores del enum.
 */
export class AdminBusinessRulesSchema1764500000000 implements MigrationInterface {
  name = 'AdminBusinessRulesSchema1764500000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      // ------------------------ 1. Configuración ---------------------------
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS monto_gasto_administrativo numeric(18,2) NOT NULL DEFAULT 1.00`,
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS plazo_minimo_retiro_ahorro_dias integer NOT NULL DEFAULT 365`,
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS monto_multa_inasistencia_reunion numeric(18,2) NOT NULL DEFAULT 5.00`,
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS periodo_vigencia_tasas_anio integer NOT NULL DEFAULT EXTRACT(YEAR FROM CURRENT_DATE)::integer`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_config_gasto_administrativo'
             AND conrelid = 'core.configuration'::regclass
         ) THEN
           ALTER TABLE core.configuration
             ADD CONSTRAINT chk_config_gasto_administrativo
             CHECK (monto_gasto_administrativo >= 0);
         END IF;
       END $$`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_config_plazo_retiro'
             AND conrelid = 'core.configuration'::regclass
         ) THEN
           ALTER TABLE core.configuration
             ADD CONSTRAINT chk_config_plazo_retiro
             CHECK (plazo_minimo_retiro_ahorro_dias >= 0 AND plazo_minimo_retiro_ahorro_dias <= 3650);
         END IF;
       END $$`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_config_multa_inasistencia'
             AND conrelid = 'core.configuration'::regclass
         ) THEN
           ALTER TABLE core.configuration
             ADD CONSTRAINT chk_config_multa_inasistencia
             CHECK (monto_multa_inasistencia_reunion >= 0);
         END IF;
       END $$`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_config_periodo_tasas'
             AND conrelid = 'core.configuration'::regclass
         ) THEN
           ALTER TABLE core.configuration
             ADD CONSTRAINT chk_config_periodo_tasas
             CHECK (periodo_vigencia_tasas_anio BETWEEN 2000 AND 2100);
         END IF;
       END $$`,

      // ------------------------ 2. Enums de estados -----------------------
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'pendiente_comite'`,
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'aprobado_comite'`,
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'aprobado_presidencia'`,
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'desembolsado'`,
      `ALTER TYPE core.member_status ADD VALUE IF NOT EXISTS 'inactivo_liquidado'`,

      // ------------------- 3. Checklist documental crédito ----------------
      `ALTER TABLE credit.application_documents ALTER COLUMN file_id DROP NOT NULL`,
      `ALTER TABLE credit.application_documents
         ADD COLUMN IF NOT EXISTS reference varchar(160)`,
      `ALTER TABLE credit.application_documents
         ADD COLUMN IF NOT EXISTS notes text`,
      `ALTER TABLE credit.application_documents
         ADD COLUMN IF NOT EXISTS registered_by uuid REFERENCES auth.users(id) ON DELETE SET NULL`,
      `ALTER TABLE credit.application_documents
         ADD COLUMN IF NOT EXISTS registered_at timestamptz NOT NULL DEFAULT now()`,
      `CREATE INDEX IF NOT EXISTS idx_application_documents_type
         ON credit.application_documents (application_id, document_type)`,

      // ------------------- 4. Decisiones por nivel ------------------------
      `ALTER TABLE credit.application_decisions
         ADD COLUMN IF NOT EXISTS stage varchar(20) NOT NULL DEFAULT 'legacy'`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_application_decision_stage'
             AND conrelid = 'credit.application_decisions'::regclass
         ) THEN
           ALTER TABLE credit.application_decisions
             ADD CONSTRAINT chk_application_decision_stage
             CHECK (stage IN ('committee', 'presidency', 'legacy'));
         END IF;
       END $$`,

      // ------------------- 5. Prórrogas de cuotas -------------------------
      `CREATE TABLE IF NOT EXISTS credit.payment_extension_requests (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         association_id uuid NOT NULL REFERENCES core.associations(id) ON DELETE RESTRICT,
         loan_id uuid NOT NULL REFERENCES credit.loans(id) ON DELETE RESTRICT,
         installment_id uuid NOT NULL REFERENCES credit.loan_installments(id) ON DELETE RESTRICT,
         member_id uuid NOT NULL REFERENCES core.members(id) ON DELETE RESTRICT,
         reason text NOT NULL,
         document_file_id uuid REFERENCES documents.files(id) ON DELETE SET NULL,
         document_reference varchar(160),
         requested_due_on date,
         status varchar(20) NOT NULL DEFAULT 'pendiente',
         requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
         requested_at timestamptz NOT NULL DEFAULT now(),
         reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
         reviewed_at timestamptz,
         review_note text,
         CONSTRAINT chk_extension_status
           CHECK (status IN ('pendiente', 'aprobada', 'rechazada')),
         CONSTRAINT chk_extension_reason
           CHECK (char_length(trim(reason)) >= 5)
       )`,
      `CREATE INDEX IF NOT EXISTS idx_extension_requests_loan
         ON credit.payment_extension_requests (loan_id, installment_id, requested_at DESC)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_extension_request_pending
         ON credit.payment_extension_requests (installment_id)
         WHERE status = 'pendiente'`,

      // ---------------- 6. Asistencia Secretaría --------------------------
      `ALTER TABLE governance.attendance_records
         ADD COLUMN IF NOT EXISTS substitute_member_id uuid REFERENCES core.members(id) ON DELETE RESTRICT`,
      `ALTER TABLE governance.attendance_records
         ADD COLUMN IF NOT EXISTS justification_text text`,
      `ALTER TABLE governance.attendance_records
         ADD COLUMN IF NOT EXISTS fine_id uuid REFERENCES governance.fines(id) ON DELETE SET NULL`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_attendance_substitute_not_self'
             AND conrelid = 'governance.attendance_records'::regclass
         ) THEN
           ALTER TABLE governance.attendance_records
             ADD CONSTRAINT chk_attendance_substitute_not_self
             CHECK (substitute_member_id IS NULL OR substitute_member_id <> member_id);
         END IF;
       END $$`,

      // ------------- 7. Comprobantes: gasto administrativo ----------------
      `ALTER TABLE finance.payment_receipts
         ADD COLUMN IF NOT EXISTS admin_fee_amount numeric(18,2) NOT NULL DEFAULT 0`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_payment_receipt_admin_fee'
             AND conrelid = 'finance.payment_receipts'::regclass
         ) THEN
           ALTER TABLE finance.payment_receipts
             ADD CONSTRAINT chk_payment_receipt_admin_fee
             CHECK (admin_fee_amount >= 0);
         END IF;
       END $$`,

      // ---------------- 8. Liquidación de haberes -------------------------
      `CREATE TABLE IF NOT EXISTS core.member_liquidations (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         association_id uuid NOT NULL REFERENCES core.associations(id) ON DELETE RESTRICT,
         member_id uuid NOT NULL REFERENCES core.members(id) ON DELETE RESTRICT,
         settlement_number varchar(32) NOT NULL,
         status varchar(20) NOT NULL DEFAULT 'emitida',
         previous_member_status varchar(30) NOT NULL,
         effective_on date NOT NULL,
         reason text NOT NULL,
         notes text,
         certificates_total numeric(18,2) NOT NULL DEFAULT 0,
         annual_savings_base numeric(18,2) NOT NULL DEFAULT 0,
         ordinary_savings_total numeric(18,2) NOT NULL DEFAULT 0,
         annual_savings_total numeric(18,2) NOT NULL DEFAULT 0,
         rendimientos_total numeric(18,2) NOT NULL DEFAULT 0,
         fines_pending_total numeric(18,2) NOT NULL DEFAULT 0,
         fines_applied_total numeric(18,2) NOT NULL DEFAULT 0,
         admin_expense numeric(18,2) NOT NULL DEFAULT 0,
         admin_expense_applied numeric(18,2) NOT NULL DEFAULT 0,
         total_haberes numeric(18,2) NOT NULL DEFAULT 0,
         total_deductions numeric(18,2) NOT NULL DEFAULT 0,
         net_payable numeric(18,2) NOT NULL DEFAULT 0,
         payment_method varchar(24) NOT NULL DEFAULT 'cash',
         external_reference varchar(120),
         fine_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
         journal_entry_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
         savings_journal_entry_id uuid REFERENCES finance.journal_entries(id) ON DELETE RESTRICT,
         loan_journal_entry_id uuid REFERENCES finance.journal_entries(id) ON DELETE RESTRICT,
         liquidated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
         created_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT uq_member_liquidation_number UNIQUE (association_id, settlement_number),
         CONSTRAINT chk_member_liquidation_status CHECK (status IN ('emitida', 'anulada')),
         CONSTRAINT chk_member_liquidation_reason CHECK (char_length(trim(reason)) >= 3),
         CONSTRAINT chk_member_liquidation_amounts CHECK (
           certificates_total >= 0 AND annual_savings_base >= 0 AND ordinary_savings_total >= 0
           AND annual_savings_total >= 0 AND rendimientos_total >= 0
           AND fines_pending_total >= 0 AND fines_applied_total >= 0
           AND admin_expense >= 0 AND admin_expense_applied >= 0
           AND total_haberes >= 0 AND total_deductions >= 0 AND net_payable >= 0
         )
       )`,
      `CREATE INDEX IF NOT EXISTS idx_member_liquidations_member
         ON core.member_liquidations (member_id, created_at DESC)`,

      // ---------------------- 9. Permisos nuevos ---------------------------
      `INSERT INTO auth.permissions (code, description)
       SELECT v.code, v.description
       FROM (
         VALUES
           ('loans.committee_approve', 'Aprobación de solicitudes de crédito en Comité de Crédito (lunes a jueves).'),
           ('loans.presidency_approve', 'Aprobación final de solicitudes de crédito por Presidencia.')
       ) AS v(code, description)
       WHERE NOT EXISTS (SELECT 1 FROM auth.permissions p WHERE p.code = v.code)`,
      `INSERT INTO auth.role_permissions (role_id, permission_id, assigned_at)
       SELECT r.id, p.id, now()
       FROM auth.roles r CROSS JOIN auth.permissions p
       WHERE r.code IN ('admin', 'credit_committee')
         AND p.code = 'loans.committee_approve'
       ON CONFLICT DO NOTHING`,
      `INSERT INTO auth.role_permissions (role_id, permission_id, assigned_at)
       SELECT r.id, p.id, now()
       FROM auth.roles r CROSS JOIN auth.permissions p
       WHERE r.code IN ('admin', 'president')
         AND p.code = 'loans.presidency_approve'
       ON CONFLICT DO NOTHING`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `DELETE FROM auth.role_permissions
        WHERE permission_id IN (
          SELECT id FROM auth.permissions
          WHERE code IN ('loans.committee_approve', 'loans.presidency_approve')
        )`,
      `DELETE FROM auth.permissions
        WHERE code IN ('loans.committee_approve', 'loans.presidency_approve')`,
      `DROP TABLE IF EXISTS core.member_liquidations`,
      `ALTER TABLE finance.payment_receipts DROP CONSTRAINT IF EXISTS chk_payment_receipt_admin_fee`,
      `ALTER TABLE finance.payment_receipts DROP COLUMN IF EXISTS admin_fee_amount`,
      `ALTER TABLE governance.attendance_records DROP CONSTRAINT IF EXISTS chk_attendance_substitute_not_self`,
      `ALTER TABLE governance.attendance_records DROP COLUMN IF EXISTS fine_id`,
      `DROP INDEX IF EXISTS credit.uq_extension_request_pending`,
      `DROP INDEX IF EXISTS credit.idx_extension_requests_loan`,
      `DROP TABLE IF EXISTS credit.payment_extension_requests`,
      `ALTER TABLE credit.application_decisions DROP CONSTRAINT IF EXISTS chk_application_decision_stage`,
      `ALTER TABLE credit.application_decisions DROP COLUMN IF EXISTS stage`,
      `DROP INDEX IF EXISTS credit.idx_application_documents_type`,
      `ALTER TABLE credit.application_documents DROP COLUMN IF EXISTS registered_at`,
      `ALTER TABLE credit.application_documents DROP COLUMN IF EXISTS registered_by`,
      `ALTER TABLE credit.application_documents DROP COLUMN IF EXISTS notes`,
      `ALTER TABLE credit.application_documents DROP COLUMN IF EXISTS reference`,
      `ALTER TABLE core.configuration DROP CONSTRAINT IF EXISTS chk_config_periodo_tasas`,
      `ALTER TABLE core.configuration DROP CONSTRAINT IF EXISTS chk_config_multa_inasistencia`,
      `ALTER TABLE core.configuration DROP CONSTRAINT IF EXISTS chk_config_plazo_retiro`,
      `ALTER TABLE core.configuration DROP CONSTRAINT IF EXISTS chk_config_gasto_administrativo`,
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS periodo_vigencia_tasas_anio`,
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS monto_multa_inasistencia_reunion`,
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS plazo_minimo_retiro_ahorro_dias`,
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS monto_gasto_administrativo`,
      // Los valores agregados a enums de PostgreSQL no se eliminan para no
      // romper filas históricas que ya los referencian.
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }
}
