import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Parámetros de la Caja — Aporte inicial editable.
 *
 * Migración aditiva y no destructiva:
 * - Garantiza la columna `aportacion_inicial_monto numeric(12,2)` en
 *   `core.configuration` con valor por defecto `50.00` (monto vigente).
 * - Ajusta la restricción para permitir cualquier monto >= 0; usar `0.00`
 *   significa que no se exige aporte inicial al alta.
 * - No modifica aportes iniciales ya registrados en
 *   `finance.member_initial_contributions`.
 */
export class InitialContributionAmountParameter1765400000000
  implements MigrationInterface
{
  name = 'InitialContributionAmountParameter1765400000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS aportacion_inicial_monto numeric(12,2) NOT NULL DEFAULT 50.00`,
    )

    await queryRunner.query(
      `ALTER TABLE core.configuration
         ALTER COLUMN aportacion_inicial_monto SET DEFAULT 50.00`,
    )

    await queryRunner.query(
      `ALTER TABLE core.configuration
         DROP CONSTRAINT IF EXISTS chk_core_configuration_aportacion_inicial_monto`,
    )

    await queryRunner.query(
      `ALTER TABLE core.configuration
         ADD CONSTRAINT chk_core_configuration_aportacion_inicial_monto
         CHECK (aportacion_inicial_monto >= 0)`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.configuration
         DROP CONSTRAINT IF EXISTS chk_core_configuration_aportacion_inicial_monto`,
    )

    await queryRunner.query(
      `ALTER TABLE core.configuration
         ADD CONSTRAINT chk_core_configuration_aportacion_inicial_monto
         CHECK (aportacion_inicial_monto >= 5.00)`,
    )
  }
}
