import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Session } from '../auth/Session'
import { User } from '../auth/User'

@Entity({ schema: 'audit', name: 'security_events' })
export class SecurityEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null

  @Column({ name: 'session_id', type: 'uuid', nullable: true })
  sessionId!: string | null

  @Column({ name: 'event_type', type: 'varchar', length: 80 })
  eventType!: string

  @Column({ name: 'severity', type: 'varchar', length: 15 })
  severity!: string

  @Column({ name: 'ip_hmac', type: 'char', length: 64, nullable: true })
  ipHmac!: string | null

  @Column({ name: 'details_redacted', type: 'jsonb', nullable: true })
  detailsRedacted!: unknown | null

  @Column({ name: 'request_id', type: 'uuid', nullable: true })
  requestId!: string | null

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date

  @ManyToOne(() => Session, { nullable: true })
  @JoinColumn({ name: 'session_id' })
  session!: Session | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'user_id' })
  user!: User | null

}
