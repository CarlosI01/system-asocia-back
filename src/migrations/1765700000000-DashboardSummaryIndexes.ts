import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Índices de apoyo para las agregaciones del resumen contable de Inicio.
 * Cubren las columnas filtradas por tipo de movimiento/recibo/desembolso y
 * estado, además de los importes sumados (INCLUDE) para favorecer index-only
 * scans en PostgreSQL.
 */
export class DashboardSummaryIndexes1765700000000 implements MigrationInterface {
  name = 'DashboardSummaryIndexes1765700000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_savings_entries_ahorro_mensual
         ON savings.savings_entries (movement_type)
         INCLUDE (savings_account_id, signed_amount)
         WHERE movement_type IN (
           'contribution',
           'contribution_reversal',
           'deposit',
           'withdrawal'
         )`,
    )
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_payment_receipts_dashboard_aggregates
         ON finance.payment_receipts (association_id, payment_kind, status)
         INCLUDE (capital_amount, interest_amount, admin_fee_amount)`,
    )
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_disbursements_dashboard_aggregates
         ON finance.disbursements (fund_id, kind, status)
         INCLUDE (amount)`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS finance.idx_disbursements_dashboard_aggregates`,
    )
    await queryRunner.query(
      `DROP INDEX IF EXISTS finance.idx_payment_receipts_dashboard_aggregates`,
    )
    await queryRunner.query(
      `DROP INDEX IF EXISTS savings.idx_savings_entries_ahorro_mensual`,
    )
  }
}
