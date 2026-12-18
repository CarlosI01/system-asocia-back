import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Configuración institucional — Monto de Aportación Inicial del alta de socio.
 *
 * Migración aditiva y no destructiva:
 * - Agrega `aportacion_inicial_monto numeric(12,2)` a `core.configuration`
 *   con valor por defecto `50.00` (el monto que estaba fijo en código).
 * - Los registros de configuraciones existentes toman el valor por defecto.
 * - Las aportaciones iniciales ya registradas viven en
 *   `finance.member_initial_contributions` y no se modifican.
 */
export class InitialContributionAmountConfiguration1765100000000
  implements MigrationInterface
{
  name = 'InitialContributionAmountConfiguration1765100000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS aportacion_inicial_monto numeric(12,2) NOT NULL DEFAULT 50.00`,
    )

    await queryRunner.query(
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_core_configuration_aportacion_inicial_monto'
             AND conrelid = 'core.configuration'::regclass
         ) THEN
           ALTER TABLE core.configuration
             ADD CONSTRAINT chk_core_configuration_aportacion_inicial_monto
             CHECK (aportacion_inicial_monto >= 5.00);
         END IF;
       END $$`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.configuration
         DROP CONSTRAINT IF EXISTS chk_core_configuration_aportacion_inicial_monto`,
    )
    await queryRunner.query(
      `ALTER TABLE core.configuration
         DROP COLUMN IF EXISTS aportacion_inicial_monto`,
    )
  }
}
