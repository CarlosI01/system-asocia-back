import { MigrationInterface, QueryRunner } from 'typeorm'

/**
 * Mejoras de negocio:
 * - socio recomendante en `core.members`;
 * - configuración operativa (cuota fija y mes de cierre anual) en
 *   `core.configuration`.
 *
 * La migración es idempotente para poder aplicarse sobre `app_dev` sin alterar
 * datos existentes. El DDL de producción se gestiona con migraciones; la
 * aplicación usa `synchronize: false`.
 */
export class BusinessImprovements1764100000000 implements MigrationInterface {
  name = 'BusinessImprovements1764100000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE core.members
        ADD COLUMN IF NOT EXISTS recomendado_por_id uuid
    `)

    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = 'fk_core_members_recomendado_por'
        ) THEN
          ALTER TABLE core.members
            ADD CONSTRAINT fk_core_members_recomendado_por
            FOREIGN KEY (recomendado_por_id)
            REFERENCES core.members(id)
            ON DELETE SET NULL;
        END IF;
      END
      $$
    `)

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_core_members_recomendado_por
        ON core.members (recomendado_por_id)
    `)

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS core.configuration (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        association_id uuid NOT NULL
          REFERENCES core.associations(id) ON DELETE CASCADE,
        monto_aportacion_mensual numeric(18,2) NOT NULL DEFAULT 25.00,
        permite_excepcion_monto boolean NOT NULL DEFAULT true,
        mes_cierre_anual smallint NOT NULL DEFAULT 12,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_core_configuration_association UNIQUE (association_id),
        CONSTRAINT chk_core_configuration_monto_positivo
          CHECK (monto_aportacion_mensual > 0),
        CONSTRAINT chk_core_configuration_mes_cierre
          CHECK (mes_cierre_anual BETWEEN 1 AND 12)
      )
    `)

    // Configuración inicial por asociación, tomando la cuota del plan activo.
    await queryRunner.query(`
      INSERT INTO core.configuration (association_id, monto_aportacion_mensual)
      SELECT association.id,
             COALESCE(
               (
                 SELECT plan.amount
                 FROM savings.contribution_plans plan
                 WHERE plan.association_id = association.id
                   AND plan.status = 'active'
                 ORDER BY plan.effective_from DESC, plan.version DESC
                 LIMIT 1
               ),
               25.00
             )
      FROM core.associations association
      WHERE NOT EXISTS (
        SELECT 1
        FROM core.configuration configuration
        WHERE configuration.association_id = association.id
      )
    `)
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS core.configuration')
    await queryRunner.query('DROP INDEX IF EXISTS core.idx_core_members_recomendado_por')
    await queryRunner.query(`
      ALTER TABLE core.members
        DROP CONSTRAINT IF EXISTS fk_core_members_recomendado_por
    `)
    await queryRunner.query(`
      ALTER TABLE core.members
        DROP COLUMN IF EXISTS recomendado_por_id
    `)
  }
}
