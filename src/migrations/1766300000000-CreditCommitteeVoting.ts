import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Votación y asistencia de los integrantes del Comité de Crédito en la
 * sesión que aprueba la solicitud. Se guarda como arreglo JSONB auditable
 * con nombre, cédula, cargo y voto (A favor / En contra / Ausente).
 */
export class CreditCommitteeVoting1766300000000 implements MigrationInterface {
  name = 'CreditCommitteeVoting1766300000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS votacion_comite jsonb`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE credit.loan_applications
         DROP COLUMN IF EXISTS votacion_comite`,
    )
  }
}
