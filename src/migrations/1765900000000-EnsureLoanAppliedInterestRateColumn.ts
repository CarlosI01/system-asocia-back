import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Asegura la columna `credit.loans.tasa_interes_aplicada` con el tipo
 * NUMERIC(5,2), valor por defecto seguro para registros existentes y sin NULL.
 *
 * Es idempotente: si la migración anterior ya creó la columna con otra
 * precisión, la normaliza y completa cualquier fila pendiente con la tasa
 * mensual vigente de Configuraciones (o 2.00% como respaldo).
 */
export class EnsureLoanAppliedInterestRateColumn1765900000000
  implements MigrationInterface
{
  name = 'EnsureLoanAppliedInterestRateColumn1765900000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE credit.loans
         ADD COLUMN IF NOT EXISTS tasa_interes_aplicada NUMERIC(5,2)`,
    )

    await queryRunner.query(
      `ALTER TABLE credit.loans
         ALTER COLUMN tasa_interes_aplicada TYPE NUMERIC(5,2)
         USING ROUND(tasa_interes_aplicada, 2)`,
    )

    await queryRunner.query(
      `UPDATE credit.loans
          SET tasa_interes_aplicada = COALESCE(
                (SELECT tasa_interes_credito_mensual
                   FROM core.configuration
                  ORDER BY updated_at DESC
                  LIMIT 1),
                2.00
              )
        WHERE tasa_interes_aplicada IS NULL`,
    )

    await queryRunner.query(
      `ALTER TABLE credit.loans
         ALTER COLUMN tasa_interes_aplicada SET DEFAULT 2.00`,
    )
    await queryRunner.query(
      `ALTER TABLE credit.loans
         ALTER COLUMN tasa_interes_aplicada SET NOT NULL`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE credit.loans
         ALTER COLUMN tasa_interes_aplicada DROP NOT NULL`,
    )
    await queryRunner.query(
      `ALTER TABLE credit.loans
         ALTER COLUMN tasa_interes_aplicada DROP DEFAULT`,
    )
  }
}
