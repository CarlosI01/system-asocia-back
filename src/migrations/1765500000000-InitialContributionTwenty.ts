import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Parámetros de la Caja — Aporte Inicial de USD 20.00.
 *
 * Migración de datos y valor por defecto:
 * - Configura el valor por defecto de `core.configuration.aportacion_inicial_monto`
 *   en `20.00`.
 * - Actualiza las configuraciones existentes que conservaban el monto anterior
 *   de `50.00` para reflejar el Aporte Inicial único y no reembolsable de USD 20.00.
 * - No modifica aportes iniciales ya registrados en
 *   `finance.member_initial_contributions`.
 */
export class InitialContributionTwenty1765500000000 implements MigrationInterface {
  name = 'InitialContributionTwenty1765500000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.configuration
         ALTER COLUMN aportacion_inicial_monto SET DEFAULT 20.00`,
    )

    await queryRunner.query(
      `UPDATE core.configuration
          SET aportacion_inicial_monto = 20.00
        WHERE aportacion_inicial_monto = 50.00`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE core.configuration
          SET aportacion_inicial_monto = 50.00
        WHERE aportacion_inicial_monto = 20.00`,
    )

    await queryRunner.query(
      `ALTER TABLE core.configuration
         ALTER COLUMN aportacion_inicial_monto SET DEFAULT 50.00`,
    )
  }
}
