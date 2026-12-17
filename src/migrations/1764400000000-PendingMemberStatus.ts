import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Agrega el estado `pending` al ciclo de membresía para representar
 * prospectos o solicitudes de ingreso en revisión antes de su aprobación.
 *
 * En PostgreSQL el valor nuevo del enum no puede usarse dentro de la misma
 * transacción que lo crea; las migraciones se ejecutan antes del seed, por lo
 * que el seed sí puede registrar socios con estado `pending`.
 */
export class PendingMemberStatus1764400000000 implements MigrationInterface {
  name = 'PendingMemberStatus1764400000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE core.member_status ADD VALUE IF NOT EXISTS 'pending'`,
    )
  }

  public async down(): Promise<void> {
    // PostgreSQL no permite eliminar un valor de enum sin recrear el tipo y
    // reescribir todas las columnas que lo usan. Se conserva para no perder
    // historial de membresía.
  }
}
