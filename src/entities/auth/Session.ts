import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Association } from '../core/Association'
import { AuthSessionStatus } from '../enums'

@Entity({ schema: 'auth', name: 'sessions' })
export class Session {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string

  @Column({ name: 'association_id', type: 'uuid', nullable: true })
  associationId!: string | null

  @Column({ name: 'status', type: 'enum', enum: AuthSessionStatus, enumName: 'auth.session_status' })
  status!: AuthSessionStatus

  @Column({ name: 'device_label', type: 'varchar', length: 120, nullable: true })
  deviceLabel!: string | null

  @Column({ name: 'device_fingerprint_hmac', type: 'char', length: 64, nullable: true })
  deviceFingerprintHmac!: string | null

  @Column({ name: 'ip_hmac', type: 'char', length: 64, nullable: true })
  ipHmac!: string | null

  @Column({ name: 'user_agent_hash', type: 'char', length: 64, nullable: true })
  userAgentHash!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @Column({ name: 'last_seen_at', type: 'timestamptz', nullable: true })
  lastSeenAt!: Date | null

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null

  @Column({ name: 'revoked_reason', type: 'varchar', length: 80, nullable: true })
  revokedReason!: string | null

  @ManyToOne(() => Association, { nullable: true })
  @JoinColumn({ name: 'association_id' })
  association!: Association | null

  @ManyToOne(() => User)
  @JoinColumn({ name: 'user_id' })
  user!: User

}
