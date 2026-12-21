import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Módulo de Secretaría — Convocatorias oficiales.
 *
 * Migración aditiva y no destructiva sobre `governance.meetings`:
 * agrega los datos de la plantilla de convocatoria (carácter, dirección,
 * referencia, orden del día, nota de asistencia, emisión y firmantes)
 * sin alterar las columnas existentes de reuniones ni la asistencia.
 */
export class ConvocationMeetingFields1765300000000 implements MigrationInterface {
  name = 'ConvocationMeetingFields1765300000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS nature varchar(80)`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS address varchar(300)`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS reference varchar(300)`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS agenda_items jsonb NOT NULL DEFAULT '[]'::jsonb`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS attendance_note text`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS issued_city varchar(120)`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS issued_date date`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS signer_name varchar(180)`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS signer_role varchar(120)`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS has_second_signer boolean NOT NULL DEFAULT false`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS second_signer_name varchar(180)`,
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS second_signer_role varchar(120)`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS second_signer_role`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS second_signer_name`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS has_second_signer`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS signer_role`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS signer_name`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS issued_date`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS issued_city`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS attendance_note`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS agenda_items`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS reference`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS address`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS nature`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }
}
