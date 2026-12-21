import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Módulo de Socios — Teléfono opcional del beneficiario.
 *
 * Migración aditiva y no destructiva: agrega `phone` a
 * `core.member_beneficiaries` para almacenar el teléfono de contacto del
 * beneficiario / persona de respaldo del socio.
 */
export class MemberBeneficiaryPhone1765200000000 implements MigrationInterface {
  name = 'MemberBeneficiaryPhone1765200000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.member_beneficiaries
         ADD COLUMN IF NOT EXISTS phone varchar(20)`,
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.member_beneficiaries
         DROP COLUMN IF EXISTS phone`,
    )
  }
}
