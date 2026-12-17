import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Session } from '../auth/Session'
import { User } from '../auth/User'

@Entity({ schema: 'auth', name: 'webauthn_challenges' })
export class WebauthnChallenge {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null

  @Column({ name: 'session_id', type: 'uuid', nullable: true })
  sessionId!: string | null

  @Column({ name: 'challenge_hmac', type: 'char', length: 64 })
  challengeHmac!: string

  @Column({ name: 'flow', type: 'varchar', length: 24 })
  flow!: string

  @Column({ name: 'rp_id', type: 'varchar', length: 253 })
  rpId!: string

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date

  @Column({ name: 'consumed_at', type: 'timestamptz', nullable: true })
  consumedAt!: Date | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Session, { nullable: true })
  @JoinColumn({ name: 'session_id' })
  session!: Session | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'user_id' })
  user!: User | null

}
