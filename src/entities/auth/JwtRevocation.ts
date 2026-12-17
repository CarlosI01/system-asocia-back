import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Session } from '../auth/Session'
import { User } from '../auth/User'

@Entity({ schema: 'auth', name: 'jwt_revocations' })
export class JwtRevocation {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'jti', type: 'uuid' })
  jti!: string

  @Column({ name: 'session_id', type: 'uuid', nullable: true })
  sessionId!: string | null

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string

  @Column({ name: 'reason', type: 'varchar', length: 80 })
  reason!: string

  @Column({ name: 'revoked_at', type: 'timestamptz' })
  revokedAt!: Date

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date

  @ManyToOne(() => Session, { nullable: true })
  @JoinColumn({ name: 'session_id' })
  session!: Session | null

  @ManyToOne(() => User)
  @JoinColumn({ name: 'user_id' })
  user!: User

}
