import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Flujo completo de aprobación de créditos por etapas (esquema):
 *
 * 1. Nuevos estados del enum `credit.application_status`:
 *    `en_revision_comite`, `pendiente_firma`, `por_desembolsar`, `rechazado`.
 * 2. Integrantes configurables del Comité de Crédito en `core.configuration`
 *    (`comite_integrantes` jsonb) para imprimir nombres y cargos en el PDF.
 *
 * El backfill de estados históricos se ejecuta en la migración siguiente para
 * poder usar los nuevos valores del enum ya confirmados.
 */
export class CreditApprovalStagesSignedDocument1766000000000
  implements MigrationInterface
{
  name = 'CreditApprovalStagesSignedDocument1766000000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'en_revision_comite'`,
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'pendiente_firma'`,
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'por_desembolsar'`,
      `ALTER TYPE credit.application_status ADD VALUE IF NOT EXISTS 'rechazado'`,
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS comite_integrantes jsonb NOT NULL DEFAULT '[]'::jsonb`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Los valores agregados al enum de PostgreSQL no se eliminan para no
    // romper filas históricas. Solo se retira la columna de configuración.
    await queryRunner.query(
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS comite_integrantes`,
    )
  }
}
