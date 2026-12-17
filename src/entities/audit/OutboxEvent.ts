import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Association } from '../core/Association'

@Entity({ schema: 'audit', name: 'outbox_events' })
export class OutboxEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'aggregate_type', type: 'varchar', length: 70 })
  aggregateType!: string

  @Column({ name: 'aggregate_id', type: 'uuid' })
  aggregateId!: string

  @Column({ name: 'event_type', type: 'varchar', length: 80 })
  eventType!: string

  @Column({ name: 'payload_redacted', type: 'jsonb' })
  payloadRedacted!: unknown

  @Column({ name: 'status', type: 'varchar', length: 24 })
  status!: string

  @Column({ name: 'attempts', type: 'int' })
  attempts!: number

  @Column({ name: 'next_attempt_at', type: 'timestamptz' })
  nextAttemptAt!: Date

  @Column({ name: 'processed_at', type: 'timestamptz', nullable: true })
  processedAt!: Date | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

}
