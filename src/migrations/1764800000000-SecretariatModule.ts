import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Módulo de Secretaría — extensión aditiva sobre las tablas de gobernanza.
 *
 * Reutiliza `governance.meetings`, `governance.attendance_records`,
 * `governance.fines`, `governance.meeting_invitees` y `documents.files` para no
 * duplicar datos ni romper los flujos existentes de Gobernanza / Portal.
 *
 * Agrega únicamente:
 * - multa aplicable por reunión (`meetings.fine_amount`);
 * - archivo de justificativo por asistencia y marca de actualización;
 * - motivo de exoneración y comprobante de pago en multas.
 */
export class SecretariatModule1764800000000 implements MigrationInterface {
  name = 'SecretariatModule1764800000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      // -------------------- Reuniones: multa aplicable ---------------------
      `ALTER TABLE governance.meetings
         ADD COLUMN IF NOT EXISTS fine_amount numeric(18,2)`,
      `DO $$
       BEGIN
         IF NOT EXISTS (
           SELECT 1 FROM pg_constraint
           WHERE conname = 'chk_meetings_fine_amount'
             AND conrelid = 'governance.meetings'::regclass
         ) THEN
           ALTER TABLE governance.meetings
             ADD CONSTRAINT chk_meetings_fine_amount
             CHECK (fine_amount IS NULL OR fine_amount >= 0);
         END IF;
       END $$`,

      // -------------- Asistencia: adjunto y actualización ------------------
      `ALTER TABLE governance.attendance_records
         ADD COLUMN IF NOT EXISTS justification_file_id uuid
         REFERENCES documents.files(id) ON DELETE SET NULL`,
      `ALTER TABLE governance.attendance_records
         ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`,
      `CREATE INDEX IF NOT EXISTS idx_attendance_records_justification_file
         ON governance.attendance_records (justification_file_id)`,

      // --------------- Multas: exoneración y comprobante --------------------
      `ALTER TABLE governance.fines
         ADD COLUMN IF NOT EXISTS waiver_reason text`,
      `ALTER TABLE governance.fines
         ADD COLUMN IF NOT EXISTS payment_proof_file_id uuid
         REFERENCES documents.files(id) ON DELETE SET NULL`,
      `CREATE INDEX IF NOT EXISTS idx_fines_meeting_status
         ON governance.fines (meeting_id, status)`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const statements = [
      `DROP INDEX IF EXISTS governance.idx_fines_meeting_status`,
      `ALTER TABLE governance.fines DROP COLUMN IF EXISTS payment_proof_file_id`,
      `ALTER TABLE governance.fines DROP COLUMN IF EXISTS waiver_reason`,
      `DROP INDEX IF EXISTS governance.idx_attendance_records_justification_file`,
      `ALTER TABLE governance.attendance_records DROP COLUMN IF EXISTS updated_at`,
      `ALTER TABLE governance.attendance_records DROP COLUMN IF EXISTS justification_file_id`,
      `ALTER TABLE governance.meetings DROP CONSTRAINT IF EXISTS chk_meetings_fine_amount`,
      `ALTER TABLE governance.meetings DROP COLUMN IF EXISTS fine_amount`,
    ]

    for (const statement of statements) {
      await queryRunner.query(statement)
    }
  }
}
