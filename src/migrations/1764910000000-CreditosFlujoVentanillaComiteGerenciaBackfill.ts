import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Backfill del módulo de Créditos (Ventanilla → Comité → Gerencia).
 * Se ejecuta después de la migración de esquema para poder usar los valores
 * nuevos del enum `credit.application_status`.
 *
 * - Migra las solicitudes del flujo anterior a los estados equivalentes:
 *   pendiente_comite → recibida_comite, aprobado_comite → en_revision_gerencia,
 *   aprobado_presidencia → aprobada_gerencia. No altera desembolsados,
 *   rechazados ni borradores del portal.
 * - Actualiza/crea los productos base de la directiva:
 *   · Crédito Productivo: mínimo USD 400.00, sin máximo (NULL), plazo 4 meses,
 *     modalidad CAPITAL_MAS_INTERES.
 *   · Crédito Emergente: USD 20.00–200.00, plazo 2 meses,
 *     modalidad CAPITAL_MAS_INTERES.
 * - No elimina ni reescribe préstamos, movimientos, socios ni políticas de
 *   otros productos (p. ej. CR-AGRO-2026).
 */
export class CreditosFlujoVentanillaComiteGerenciaBackfill1764910000000
  implements MigrationInterface
{
  name = 'CreditosFlujoVentanillaComiteGerenciaBackfill1764910000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      // ------------------- 1. Estados históricos ----------------------------
      `UPDATE credit.loan_applications
          SET status = 'recibida_comite'::credit.application_status
        WHERE status::text = 'pendiente_comite'`,
      `UPDATE credit.loan_applications
          SET status = 'en_revision_gerencia'::credit.application_status
        WHERE status::text = 'aprobado_comite'`,
      `UPDATE credit.loan_applications
          SET status = 'aprobada_gerencia'::credit.application_status
        WHERE status::text = 'aprobado_presidencia'`,

      // ------------------- 2. Productos base -------------------------------
      `DO $$
       DECLARE
         assoc record;
         spec record;
         v_product_id uuid;
         v_policy_id uuid;
         v_admin_user uuid;
       BEGIN
         SELECT id INTO v_admin_user
           FROM auth.users
          ORDER BY created_at ASC
          LIMIT 1;

         FOR assoc IN SELECT id FROM core.associations LOOP
           FOR spec IN
             SELECT * FROM (VALUES
               ('CR-PRODUCTIVO', 'Crédito Productivo',
                'Crédito productivo de monto mínimo USD 400 y plazo de 4 meses.',
                400.00::numeric, NULL::numeric, 4, 16.000000::numeric),
               ('CR-EMERGENTE', 'Crédito Emergente',
                'Crédito emergente de USD 20 a USD 200 y plazo de 2 meses.',
                20.00::numeric, 200.00::numeric, 2, 24.000000::numeric)
             ) AS t(code, name, description, min_amount, max_amount, term_months, rate)
           LOOP
             SELECT id INTO v_product_id
               FROM credit.credit_products
              WHERE association_id = assoc.id AND code = spec.code
              LIMIT 1;

             IF v_product_id IS NULL THEN
               INSERT INTO credit.credit_products
                 (association_id, code, name, description, active)
               VALUES
                 (assoc.id, spec.code, spec.name, spec.description, true)
               RETURNING id INTO v_product_id;
             ELSE
               UPDATE credit.credit_products
                  SET name = spec.name,
                      description = spec.description,
                      active = true
                WHERE id = v_product_id;
             END IF;

             SELECT id INTO v_policy_id
               FROM credit.credit_policy_versions
              WHERE product_id = v_product_id
              ORDER BY (effective_to IS NULL) DESC, version DESC
              LIMIT 1;

             IF v_policy_id IS NULL THEN
               INSERT INTO credit.credit_policy_versions (
                 product_id, version, effective_from, effective_to,
                 min_membership_months, min_contribution_months, contribution_lookback_months,
                 max_pending_contribution_periods, max_missed_contribution_periods, max_active_loans,
                 min_amount, max_amount, min_term_months, max_term_months, allowed_term_months,
                 interest_rate_percent, interest_rate_period, rate_convention,
                 amortization_method, payment_frequency_months,
                 limit_by_savings, savings_multiplier, limit_by_payment_capacity,
                 payment_capacity_ratio, limit_by_history, first_credit_limit_ratio,
                 late_history_limit_ratio, require_guarantor, allow_prepayment,
                 block_if_loan_overdue, requires_separate_approval, modalidad_pago, created_by
               ) VALUES (
                 v_product_id, 1, CURRENT_DATE, NULL,
                 0, 0, 12, 12, 12, 2,
                 spec.min_amount, spec.max_amount, spec.term_months, spec.term_months,
                 to_jsonb(ARRAY[spec.term_months]),
                 spec.rate, 'annual', 'nominal', 'french', 1,
                 false, NULL, false, 0.300000,
                 false, 0.750000, 0.500000, false,
                 true, true, true, 'CAPITAL_MAS_INTERES', v_admin_user
               );
             ELSE
               UPDATE credit.credit_policy_versions
                  SET min_amount = spec.min_amount,
                      max_amount = spec.max_amount,
                      min_term_months = spec.term_months,
                      max_term_months = spec.term_months,
                      allowed_term_months = to_jsonb(ARRAY[spec.term_months]),
                      interest_rate_percent = spec.rate,
                      interest_rate_period = 'annual',
                      amortization_method = 'french',
                      payment_frequency_months = 1,
                      modalidad_pago = 'CAPITAL_MAS_INTERES'
                WHERE id = v_policy_id;
             END IF;
           END LOOP;
         END LOOP;
       END $$`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(): Promise<void> {
    // Backfill no destructivo: no se revierten estados ni productos para no
    // perder solicitudes o configuraciones ya utilizadas por el módulo.
  }
}
