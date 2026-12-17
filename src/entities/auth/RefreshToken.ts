import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Session } from '../auth/Session'
import { AuthRefreshStatus } from '../enums'

@Entity({ schema: 'auth', name: 'refresh_tokens' })
export class RefreshToken {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'session_id', type: 'uuid' })
  sessionId!: string

  @Column({ name: 'parent_token_id', type: 'uuid', nullable: true })
  parentTokenId!: string | null

  @Column({ name: 'family_id', type: 'uuid' })
  familyId!: string

  @Column({ name: 'token_hmac', type: 'char', length: 64 })
  tokenHmac!: string

  @Column({ name: 'jwt_jti', type: 'uuid', nullable: true })
  jwtJti!: string | null

  @Column({ name: 'status', type: 'enum', enum: AuthRefreshStatus, enumName: 'auth.refresh_status' })
  status!: AuthRefreshStatus

  @Column({ name: 'issued_at', type: 'timestamptz' })
  issuedAt!: Date

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date

  @Column({ name: 'rotated_at', type: 'timestamptz', nullable: true })
  rotatedAt!: Date | null

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null

  @Column({ name: 'reuse_detected_at', type: 'timestamptz', nullable: true })
  reuseDetectedAt!: Date | null

  @ManyToOne(() => RefreshToken, { nullable: true })
  @JoinColumn({ name: 'parent_token_id' })
  parentToken!: RefreshToken | null

  @ManyToOne(() => Session)
  @JoinColumn({ name: 'session_id' })
  session!: Session

}
