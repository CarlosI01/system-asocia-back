import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Módulo 1 — Expediente digital del socio.
 *
 * Extiende `core.members` de forma no destructiva para guardar la referencia
 * del PDF de la cédula de identidad subido por el Panel Administrativo. El
 * archivo físico se almacena en `uploads/socios/cedulas/` y aquí se conserva
 * la ruta relativa, el nombre original, el tamaño y la fecha de carga.
 *
 * Los socios existentes (AS-001…AS-033) no se modifican: las nuevas columnas
 * quedan NULL hasta que se cargue su documento.
 */
export class MemberExpedienteDigital1764600000000 implements MigrationInterface {
  name = 'MemberExpedienteDigital1764600000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `ALTER TABLE core.members
         ADD COLUMN IF NOT EXISTS cedula_pdf_path varchar(500)`,
      `ALTER TABLE core.members
         ADD COLUMN IF NOT EXISTS cedula_pdf_name varchar(255)`,
      `ALTER TABLE core.members
         ADD COLUMN IF NOT EXISTS cedula_pdf_size bigint`,
      `ALTER TABLE core.members
         ADD COLUMN IF NOT EXISTS cedula_pdf_uploaded_at timestamptz`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1
           FROM pg_constraint
           WHERE conname = 'chk_core_members_cedula_pdf_size'
             AND conrelid = 'core.members'::regclass
         ) THEN
           ALTER TABLE core.members
             ADD CONSTRAINT chk_core_members_cedula_pdf_size
             CHECK (
               cedula_pdf_size IS NULL
               OR (cedula_pdf_size > 0 AND cedula_pdf_size <= 5242880)
             );
         END IF;
       END $$`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `ALTER TABLE core.members
         DROP CONSTRAINT IF EXISTS chk_core_members_cedula_pdf_size`,
      `ALTER TABLE core.members DROP COLUMN IF EXISTS cedula_pdf_uploaded_at`,
      `ALTER TABLE core.members DROP COLUMN IF EXISTS cedula_pdf_size`,
      `ALTER TABLE core.members DROP COLUMN IF EXISTS cedula_pdf_name`,
      `ALTER TABLE core.members DROP COLUMN IF EXISTS cedula_pdf_path`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }
}
