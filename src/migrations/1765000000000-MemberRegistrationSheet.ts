import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Módulo de Socios — Ficha de Inscripción real.
 *
 * Migración aditiva y no destructiva:
 * - `core.persons`: lugar de nacimiento, nacionalidad, actividad laboral y
 *   ubicación estructurada (dirección, ciudad, provincia).
 * - `core.members`: respuesta a "¿Es socio de la asociación 15 de septiembre?",
 *   socio representante, checklists de autorización/términos y fecha de
 *   aceptación.
 * - `core.member_beneficiaries`: beneficiario / persona de respaldo editable
 *   (un registro vigente por socio, cédula cifrada).
 * - `core.configuration`: obligatoriedad de la planilla de luz y textos
 *   institucionales editables de autorización y términos y condiciones.
 *
 * La planilla de luz se almacena como documento del expediente
 * (`documents.files` + `core.member_documents` con `document_type =
 * 'planilla_luz'`), por lo que no requiere columnas adicionales.
 */
export class MemberRegistrationSheet1765000000000 implements MigrationInterface {
  name = 'MemberRegistrationSheet1765000000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      // ------------------ 1. Datos personales / ubicación -------------------
      `ALTER TABLE core.persons
         ADD COLUMN IF NOT EXISTS birth_place varchar(160)`,
      `ALTER TABLE core.persons
         ADD COLUMN IF NOT EXISTS nationality varchar(80)`,
      `ALTER TABLE core.persons
         ADD COLUMN IF NOT EXISTS occupation varchar(160)`,
      `ALTER TABLE core.persons
         ADD COLUMN IF NOT EXISTS address_line varchar(300)`,
      `ALTER TABLE core.persons
         ADD COLUMN IF NOT EXISTS city varchar(120)`,
      `ALTER TABLE core.persons
         ADD COLUMN IF NOT EXISTS province varchar(120)`,

      // --------------- 2. Información complementaria y firma ---------------
      `ALTER TABLE core.members
         ADD COLUMN IF NOT EXISTS is_socio_15_septiembre boolean`,
      `ALTER TABLE core.members
         ADD COLUMN IF NOT EXISTS represented_by_member_id uuid`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'fk_core_members_represented_by'
             AND conrelid = 'core.members'::regclass
         ) THEN
           ALTER TABLE core.members
             ADD CONSTRAINT fk_core_members_represented_by
             FOREIGN KEY (represented_by_member_id)
             REFERENCES core.members(id) ON DELETE SET NULL;
         END IF;
       END $$`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_core_members_represented_by_not_self'
             AND conrelid = 'core.members'::regclass
         ) THEN
           ALTER TABLE core.members
             ADD CONSTRAINT chk_core_members_represented_by_not_self
             CHECK (represented_by_member_id IS NULL OR represented_by_member_id <> id);
         END IF;
       END $$`,
      `CREATE INDEX IF NOT EXISTS idx_core_members_represented_by
         ON core.members (represented_by_member_id)`,
      `ALTER TABLE core.members
         ADD COLUMN IF NOT EXISTS authorization_accepted boolean NOT NULL DEFAULT false`,
      `ALTER TABLE core.members
         ADD COLUMN IF NOT EXISTS terms_accepted boolean NOT NULL DEFAULT false`,
      `ALTER TABLE core.members
         ADD COLUMN IF NOT EXISTS authorization_accepted_at timestamptz`,

      // ------------- 3. Beneficiario / persona de respaldo ------------------
      `CREATE TABLE IF NOT EXISTS core.member_beneficiaries (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         member_id uuid NOT NULL REFERENCES core.members(id) ON DELETE CASCADE,
         full_name varchar(280) NOT NULL,
         identity_ciphertext bytea NOT NULL,
         identity_last4 char(4) NOT NULL,
         relationship varchar(80),
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now(),
         CONSTRAINT uq_core_member_beneficiaries_member UNIQUE (member_id),
         CONSTRAINT chk_core_member_beneficiaries_full_name
           CHECK (char_length(trim(full_name)) >= 2)
       )`,

      // --------------- 4. Configuración de ficha / planilla -----------------
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS planilla_luz_obligatoria boolean NOT NULL DEFAULT false`,
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS texto_autorizacion_caja text NOT NULL DEFAULT 'Autorizo a la Caja de Ahorro de la Asociación 15 de Septiembre a solicitar, verificar, conservar y tratar mi información personal y financiera para la gestión de mi membresía, ahorros, créditos y demás servicios institucionales.'`,
      `ALTER TABLE core.configuration
         ADD COLUMN IF NOT EXISTS texto_terminos_condiciones text NOT NULL DEFAULT 'He leído y acepto los términos y condiciones de la Caja de Ahorro.'`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS texto_terminos_condiciones`,
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS texto_autorizacion_caja`,
      `ALTER TABLE core.configuration DROP COLUMN IF EXISTS planilla_luz_obligatoria`,
      `DROP TABLE IF EXISTS core.member_beneficiaries`,
      `ALTER TABLE core.members DROP COLUMN IF EXISTS authorization_accepted_at`,
      `ALTER TABLE core.members DROP COLUMN IF EXISTS terms_accepted`,
      `ALTER TABLE core.members DROP COLUMN IF EXISTS authorization_accepted`,
      `DROP INDEX IF EXISTS core.idx_core_members_represented_by`,
      `ALTER TABLE core.members DROP CONSTRAINT IF EXISTS chk_core_members_represented_by_not_self`,
      `ALTER TABLE core.members DROP CONSTRAINT IF EXISTS fk_core_members_represented_by`,
      `ALTER TABLE core.members DROP COLUMN IF EXISTS represented_by_member_id`,
      `ALTER TABLE core.members DROP COLUMN IF EXISTS is_socio_15_septiembre`,
      `ALTER TABLE core.persons DROP COLUMN IF EXISTS province`,
      `ALTER TABLE core.persons DROP COLUMN IF EXISTS city`,
      `ALTER TABLE core.persons DROP COLUMN IF EXISTS address_line`,
      `ALTER TABLE core.persons DROP COLUMN IF EXISTS occupation`,
      `ALTER TABLE core.persons DROP COLUMN IF EXISTS nationality`,
      `ALTER TABLE core.persons DROP COLUMN IF EXISTS birth_place`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }
}
