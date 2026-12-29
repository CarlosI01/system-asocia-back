import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Configuración de autoridades del crédito, gastos administrativos y
 * desgravamen + datos congelados de la sesión de Comité y prenda en cada
 * solicitud. Las 3 plantillas oficiales (Resolución, Pagaré y Acta) se
 * generan a partir de estos valores.
 */
export class CreditCommitteeDocumentsAndAuthorities1766100000000
  implements MigrationInterface
{
  name = 'CreditCommitteeDocumentsAndAuthorities1766100000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS credito_gastos_administrativos numeric(18,2) NOT NULL DEFAULT 0`,
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS credito_desgravamen numeric(18,2) NOT NULL DEFAULT 0`,
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS credito_autoridades jsonb NOT NULL DEFAULT '{}'::jsonb`,
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS acta_numero varchar(60)`,
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS acta_ciudad varchar(120)`,
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS acta_fecha_reunion date`,
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS acta_hora_inicio varchar(20)`,
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS acta_hora_fin varchar(20)`,
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS credito_gastos_administrativos numeric(18,2)`,
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS credito_desgravamen numeric(18,2)`,
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS descripcion_prenda text`,
      `ALTER TABLE credit.loan_applications
         ADD COLUMN IF NOT EXISTS credito_autoridades jsonb`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `ALTER TABLE credit.loan_applications DROP COLUMN IF EXISTS credito_autoridades`,
      `ALTER TABLE credit.loan_applications DROP COLUMN IF EXISTS descripcion_prenda`,
      `ALTER TABLE credit.loan_applications DROP COLUMN IF EXISTS credito_desgravamen`,
      `ALTER TABLE credit.loan_applications DROP COLUMN IF EXISTS credito_gastos_administrativos`,
      `ALTER TABLE credit.loan_applications DROP COLUMN IF EXISTS acta_hora_fin`,
      `ALTER TABLE credit.loan_applications DROP COLUMN IF EXISTS acta_hora_inicio`,
      `ALTER TABLE credit.loan_applications DROP COLUMN IF EXISTS acta_fecha_reunion`,
      `ALTER TABLE credit.loan_applications DROP COLUMN IF EXISTS acta_ciudad`,
      `ALTER TABLE credit.loan_applications DROP COLUMN IF EXISTS acta_numero`,
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS credito_autoridades`,
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS credito_desgravamen`,
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS credito_gastos_administrativos`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }
}
