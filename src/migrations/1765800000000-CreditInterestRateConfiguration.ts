import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Tasa de interés configurable para créditos.
 *
 * - `core.configuration.tasa_interes_credito_mensual`: porcentaje mensual
 *   editable desde Configuraciones (por defecto 2.0000%).
 * - `credit.loans.tasa_interes_aplicada`: tasa mensual congelada al crear el
 *   crédito. Los créditos existentes se backfillean con la tasa efectiva
 *   mensual que ya tenían (mensual directa o anual / 12), sin cambiar sus
 *   cronogramas.
 */
export class CreditInterestRateConfiguration1765800000000
  implements MigrationInterface
{
  name = 'CreditInterestRateConfiguration1765800000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS tasa_interes_credito_mensual
           numeric(12,6) NOT NULL DEFAULT 2.000000`,
    )

    await queryRunner.query(
      `ALTER TABLE core.configuration
         DROP CONSTRAINT IF EXISTS chk_core_configuration_tasa_interes_credito_mensual`,
    )
    await queryRunner.query(
      `ALTER TABLE core.configuration
         ADD CONSTRAINT chk_core_configuration_tasa_interes_credito_mensual
         CHECK (tasa_interes_credito_mensual >= 0 AND tasa_interes_credito_mensual <= 100)`,
    )

    await queryRunner.query(
      `ALTER TABLE credit.loans
         ADD COLUMN IF NOT EXISTS tasa_interes_aplicada numeric(12,6)`,
    )

    await queryRunner.query(
      `UPDATE credit.loans
          SET tasa_interes_aplicada = ROUND(
                CASE
                  WHEN rate_period = 'monthly' THEN interest_rate_percent
                  ELSE interest_rate_percent / 12
                END,
                6
              )
        WHERE tasa_interes_aplicada IS NULL`,
    )

    await queryRunner.query(
      `ALTER TABLE credit.loans
         ALTER COLUMN tasa_interes_aplicada SET NOT NULL`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE credit.loans
         DROP COLUMN IF EXISTS tasa_interes_aplicada`,
    )
    await queryRunner.query(
      `ALTER TABLE core.configuration
         DROP CONSTRAINT IF EXISTS chk_core_configuration_tasa_interes_credito_mensual`,
    )
    await queryRunner.query(
      `ALTER TABLE core.configuration
         DROP COLUMN IF EXISTS tasa_interes_credito_mensual`,
    )
  }
}
