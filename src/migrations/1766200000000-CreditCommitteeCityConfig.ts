import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Ciudad por defecto de la sesión del Comité de Crédito. Se usa para
 * precargar el campo `ciudad` en el modal de aprobación (fallback: Vinces).
 */
export class CreditCommitteeCityConfig1766200000000 implements MigrationInterface {
  name = 'CreditCommitteeCityConfig1766200000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS ciudad_credito varchar(120) NOT NULL DEFAULT 'Vinces'`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS ciudad_credito`,
    )
  }
}
