import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Backfill de la fase directiva. Se ejecuta después de la migración de esquema
 * para poder usar los nuevos valores del enum `credit.application_status`.
 *
 * - Mapea estados históricos de solicitudes al flujo de dos niveles.
 * - Siembra los productos Crédito Productivo y Crédito Emergente con su
 *   política inicial (montos/plazos fijos según directiva; tasa editable).
 * No elimina ni reescribe solicitudes, préstamos, socios ni movimientos.
 */
export class AdminBusinessRulesBackfill1764510000000 implements MigrationInterface {
  name = 'AdminBusinessRulesBackfill1764510000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `UPDATE credit.loan_applications
          SET status = 'pendiente_comite'::credit.application_status
        WHERE status::text IN ('submitted', 'documents_required', 'evaluating', 'recommended')`,
      `UPDATE credit.loan_applications
          SET status = 'aprobado_presidencia'::credit.application_status
        WHERE status::text = 'approved'`,
      `UPDATE credit.loan_applications
          SET status = 'desembolsado'::credit.application_status
        WHERE status::text = 'active'`,

      // Productos iniciales solicitados por la directiva.
      `DO $$
       DECLARE
         assoc record;
         spec record;
         v_product_id uuid;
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
                'Crédito productivo de monto y plazo fijo. Tasa y condiciones configurables por la directiva.',
                400.00::numeric, 400.00::numeric, 4, 4, 16.000000::numeric),
               ('CR-EMERGENTE', 'Crédito Emergente',
                'Crédito emergente de hasta USD 200. Plazo y tasa configurables por la directiva.',
                20.00::numeric, 200.00::numeric, 1, 12, 24.000000::numeric)
             ) AS t(code, name, description, min_amount, max_amount, min_term, max_term, rate)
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
             END IF;

             IF NOT EXISTS (
               SELECT 1 FROM credit.credit_policy_versions pv WHERE pv.product_id = v_product_id
             ) THEN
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
                 block_if_loan_overdue, requires_separate_approval, created_by
               ) VALUES (
                 v_product_id, 1, CURRENT_DATE, NULL,
                 0, 0, 12,
                 12, 12, 2,
                 spec.min_amount, spec.max_amount, spec.min_term, spec.max_term, NULL,
                 spec.rate, 'annual', 'nominal',
                 'french', 1,
                 false, NULL, false,
                 0.300000, false, 0.750000,
                 0.500000, false, true,
                 true, true, v_admin_user
               );
             END IF;
           END LOOP;
         END LOOP;
       END $$`,

      // La multa configurable inicia en el monto de la política vigente si existe.
      `UPDATE core.configuration c
          SET monto_multa_inasistencia_reunion = COALESCE((
            SELECT fp.fine_amount
              FROM governance.fine_policies fp
             WHERE fp.association_id = c.association_id
             ORDER BY (fp.effective_to IS NULL) DESC, fp.version DESC
             LIMIT 1
          ), c.monto_multa_inasistencia_reunion)
        WHERE c.monto_multa_inasistencia_reunion = 5.00`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // El backfill es no destructivo. No se revierten los estados migrados ni se
    // eliminan productos para no perder solicitudes o políticas ya utilizadas.
  }
}
