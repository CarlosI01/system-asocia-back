import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Backfill no destructivo del flujo de aprobación por etapas:
 * - recibida_comite  -> en_revision_comite
 * - aprobada_gerencia -> por_desembolsar
 * - rechazada_comite / rechazada_gerencia -> rechazado
 * - en_revision_gerencia sin documento firmado -> pendiente_firma
 */
export class CreditApprovalStagesBackfill1766010000000
  implements MigrationInterface
{
  name = 'CreditApprovalStagesBackfill1766010000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    const updates = [
      `UPDATE credit.loan_applications
          SET status = 'en_revision_comite'::credit.application_status
        WHERE status::text = 'recibida_comite'`,
      `UPDATE credit.loan_applications
          SET status = 'por_desembolsar'::credit.application_status
        WHERE status::text = 'aprobada_gerencia'`,
      `UPDATE credit.loan_applications
          SET status = 'rechazado'::credit.application_status
        WHERE status::text IN ('rechazada_comite', 'rechazada_gerencia')`,
      `UPDATE credit.loan_applications application
          SET status = 'pendiente_firma'::credit.application_status
        WHERE application.status::text = 'en_revision_gerencia'
          AND NOT EXISTS (
            SELECT 1
              FROM credit.application_documents document
             WHERE document.application_id = application.id
               AND document.document_type = 'solicitud_firmada'
               AND document.file_id IS NOT NULL
          )`,
    ]

    for (const statement of updates) {
      await queryRunner.query(statement)
    }
  }

  public async down(): Promise<void> {
    // Backfill no destructivo: no se revierten estados para no perder el avance
    // de solicitudes ya trabajadas con el nuevo flujo.
  }
}
