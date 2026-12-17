import { MigrationInterface, QueryRunner } from 'typeorm'

export class InitialSchema1760000000000 implements MigrationInterface {
  name = 'InitialSchema1760000000000'

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('CREATE EXTENSION IF NOT EXISTS pgcrypto')
    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS core')
    await queryRunner.query('CREATE SCHEMA IF NOT EXISTS audit')

    await queryRunner.query(`
      CREATE TABLE core.users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        full_name varchar(160) NOT NULL,
        email varchar(254) NOT NULL,
        password_hash varchar(255) NOT NULL,
        roles text[] NOT NULL DEFAULT ARRAY['member']::text[],
        status varchar(24) NOT NULL DEFAULT 'active',
        last_login_at timestamptz NULL,
        version integer NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_core_users_status CHECK (status IN ('active', 'inactive', 'suspended'))
      )
    `)

    await queryRunner.query('CREATE UNIQUE INDEX uq_core_users_email ON core.users (email)')
    await queryRunner.query('CREATE INDEX idx_core_users_roles ON core.users USING gin (roles)')

    await queryRunner.query(`
      CREATE TABLE audit.audit_logs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        organization_id uuid NULL,
        actor_user_id uuid NULL,
        action varchar(80) NOT NULL,
        entity_type varchar(80) NULL,
        entity_id varchar(80) NULL,
        before jsonb NULL,
        after jsonb NULL,
        reason varchar(500) NULL,
        trace_id varchar(64) NULL,
        ip_address varchar(64) NULL,
        user_agent text NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      )
    `)

    await queryRunner.query('CREATE INDEX idx_audit_logs_entity ON audit.audit_logs (entity_type, entity_id)')
    await queryRunner.query(
      'CREATE INDEX idx_audit_logs_actor_created ON audit.audit_logs (actor_user_id, created_at DESC)',
    )
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE IF EXISTS audit.audit_logs')
    await queryRunner.query('DROP TABLE IF EXISTS core.users')
  }
}
