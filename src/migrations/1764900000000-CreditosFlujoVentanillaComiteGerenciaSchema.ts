import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Módulo de Créditos con separación estricta de roles
 * (Ventanilla → Comité/Mesa de Crédito → Gerencia/Desembolso).
 *
 * Migración de esquema, no destructiva:
 * - Agrega los estados nuevos al enum `credit.application_status`.
 * - Agrega `modalidad_pago` (CAPITAL_MAS_INTERES | SOLO_INTERES) a
 *   solicitudes, préstamos y versiones de política.
 * - Permite `max_amount` nulo en la política (productos sin tope máximo,
 *   p. ej. Crédito Productivo).
 * - Agrega `actor_role` a decisiones y eventos de estado para la auditoría
 *   por etapa (usuario, rol, fecha y observación/motivo).
 * - Crea el permiso `loans.window` para la recepción en Ventanilla.
 *
 * El backfill de estados históricos y el ajuste de productos base se ejecutan
 * en la migración siguiente para poder usar los valores nuevos del enum.
 */
export class CreditosFlujoVentanillaComiteGerenciaSchema1764900000000
  implements MigrationInterface
{
  name = 'CreditosFlujoVentanillaComiteGerenciaSchema1764900000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      // ------------------- 1. Nuevos estados del flujo ----------------------
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'recibida_comite'`,
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'en_revision_gerencia'`,
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'aprobada_gerencia'`,
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'rechazada_comite'`,
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'rechazada_gerencia'`,

      // ------------- 2. Modalidad de pago en solicitudes/préstamos ---------
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS modalidad_pago varchar(30) NOT NULL DEFAULT 'CAPITAL_MAS_INTERES'`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_application_modalidad_pago'
             AND conrelid = 'credit.loan_applications'::regclass
         ) THEN
           ALTER TABLE credit.loan_applications
             ADD CONSTRAINT chk_application_modalidad_pago
             CHECK (modalidad_pago IN ('CAPITAL_MAS_INTERES', 'SOLO_INTERES'));
         END IF;
       END $$`,
      `ALTER TABLE credit.loans
         ADD COLUMN IF NOT EXISTS modalidad_pago varchar(30) NOT NULL DEFAULT 'CAPITAL_MAS_INTERES'`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_loan_modalidad_pago'
             AND conrelid = 'credit.loans'::regclass
         ) THEN
           ALTER TABLE credit.loans
             ADD CONSTRAINT chk_loan_modalidad_pago
             CHECK (modalidad_pago IN ('CAPITAL_MAS_INTERES', 'SOLO_INTERES'));
         END IF;
       END $$`,

      // ------- 3. Catálogo: máximo opcional y modalidad del producto -------
      `ALTER TABLE credit.credit_policy_versions ALTER COLUMN max_amount DROP NOT NULL`,
      `ALTER TABLE credit.credit_policy_versions DROP CONSTRAINT IF EXISTS chk_credit_amount_range`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_credit_amount_range'
             AND conrelid = 'credit.credit_policy_versions'::regclass
         ) THEN
           ALTER TABLE credit.credit_policy_versions
             ADD CONSTRAINT chk_credit_amount_range
             CHECK (min_amount >= 0 AND (max_amount IS NULL OR max_amount >= min_amount));
         END IF;
       END $$`,
      `ALTER TABLE credit.credit_policy_versions
         ADD COLUMN IF NOT EXISTS modalidad_pago varchar(30) NOT NULL DEFAULT 'CAPITAL_MAS_INTERES'`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_policy_modalidad_pago'
             AND conrelid = 'credit.credit_policy_versions'::regclass
         ) THEN
           ALTER TABLE credit.credit_policy_versions
             ADD CONSTRAINT chk_policy_modalidad_pago
             CHECK (modalidad_pago IN ('CAPITAL_MAS_INTERES', 'SOLO_INTERES'));
         END IF;
       END $$`,

      // ------------------- 4. Auditoría por etapa ---------------------------
      `ALTER TABLE credit.application_decisions
         ADD COLUMN IF NOT EXISTS actor_role varchar(80)`,
      `ALTER TABLE credit.application_status_events
         ADD COLUMN IF NOT EXISTS actor_role varchar(80)`,
      `ALTER TABLE credit.application_decisions DROP CONSTRAINT IF EXISTS chk_application_decision_stage`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_application_decision_stage'
             AND conrelid = 'credit.application_decisions'::regclass
         ) THEN
           ALTER TABLE credit.application_decisions
             ADD CONSTRAINT chk_application_decision_stage
             CHECK (stage IN ('legacy', 'committee', 'presidency', 'comite', 'gerencia'));
         END IF;
       END $$`,

      // -------------- 5. Permiso de Ventanilla (recepción) -----------------
      `INSERT INTO auth.permissions (code, description)
       VALUES ('loans.window', 'Recepción de solicitudes de crédito en ventanilla')
       ON CONFLICT (code) DO NOTHING`,
      `INSERT INTO auth.role_permissions (role_id, permission_id, assigned_at)
       SELECT r.id, p.id, now()
         FROM auth.roles r
        CROSS JOIN auth.permissions p
        WHERE r.code IN ('credit_officer', 'admin')
          AND p.code = 'loans.window'
       ON CONFLICT DO NOTHING`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Los valores agregados al enum de PostgreSQL no se pueden eliminar de
    // forma directa; se conservan para no romper filas históricas.
    const statements = [
      `DELETE FROM auth.role_permissions
        WHERE permission_id IN (SELECT id FROM auth.permissions WHERE code = 'loans.window')`,
      `DELETE FROM auth.permissions WHERE code = 'loans.window'`,
      `ALTER TABLE credit.application_decisions DROP CONSTRAINT IF EXISTS chk_application_decision_stage`,
      `ALTER TABLE credit.application_decisions
         ADD CONSTRAINT chk_application_decision_stage
         CHECK (stage IN ('legacy', 'committee', 'presidency'))`,
      `ALTER TABLE credit.application_decisions DROP COLUMN IF EXISTS actor_role`,
      `ALTER TABLE credit.application_status_events DROP COLUMN IF EXISTS actor_role`,
      `ALTER TABLE credit.credit_policy_versions DROP CONSTRAINT IF EXISTS chk_policy_modalidad_pago`,
      `ALTER TABLE credit.credit_policy_versions DROP COLUMN IF EXISTS modalidad_pago`,
      `ALTER TABLE credit.credit_policy_versions DROP CONSTRAINT IF EXISTS chk_credit_amount_range`,
      `UPDATE credit.credit_policy_versions SET max_amount = min_amount WHERE max_amount IS NULL`,
      `ALTER TABLE credit.credit_policy_versions ALTER COLUMN max_amount SET NOT NULL`,
      `ALTER TABLE credit.credit_policy_versions
         ADD CONSTRAINT chk_credit_amount_range
         CHECK (min_amount >= 0 AND max_amount >= min_amount)`,
      `ALTER TABLE credit.loans DROP CONSTRAINT IF EXISTS chk_loan_modalidad_pago`,
      `ALTER TABLE credit.loans DROP COLUMN IF EXISTS modalidad_pago`,
      `ALTER TABLE credit.loan_applications DROP CONSTRAINT IF EXISTS chk_application_modalidad_pago`,
      `ALTER TABLE credit.loan_applications DROP COLUMN IF EXISTS modalidad_pago`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }
}
