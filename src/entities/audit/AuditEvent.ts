import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Association } from '../core/Association'

@Entity({ schema: 'audit', name: 'audit_events' })
export class AuditEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid', nullable: true })
  associationId!: string | null

  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null

  @Column({ name: 'actor_role_snapshot', type: 'varchar', length: 80, nullable: true })
  actorRoleSnapshot!: string | null

  @Column({ name: 'event_type', type: 'varchar', length: 80 })
  eventType!: string

  @Column({ name: 'entity_schema', type: 'varchar', length: 60 })
  entitySchema!: string

  @Column({ name: 'entity_table', type: 'varchar', length: 100 })
  entityTable!: string

  @Column({ name: 'entity_id', type: 'uuid', nullable: true })
  entityId!: string | null

  @Column({ name: 'old_values_redacted', type: 'jsonb', nullable: true })
  oldValuesRedacted!: unknown | null

  @Column({ name: 'new_values_redacted', type: 'jsonb', nullable: true })
  newValuesRedacted!: unknown | null

  @Column({ name: 'request_id', type: 'uuid', nullable: true })
  requestId!: string | null

  @Column({ name: 'ip_hmac', type: 'char', length: 64, nullable: true })
  ipHmac!: string | null

  @Column({ name: 'user_agent_hash', type: 'char', length: 64, nullable: true })
  userAgentHash!: string | null

  @Column({ name: 'outcome', type: 'varchar', length: 20 })
  outcome!: string

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'actor_user_id' })
  actorUser!: User | null

  @ManyToOne(() => Association, { nullable: true })
  @JoinColumn({ name: 'association_id' })
  association!: Association | null

}
