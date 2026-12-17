import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Association } from '../core/Association'

@Entity({ schema: 'auth', name: 'security_policies' })
export class SecurityPolicy {
  @PrimaryColumn({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'jwt_access_ttl_seconds', type: 'int' })
  jwtAccessTtlSeconds!: number

  @Column({ name: 'refresh_absolute_days', type: 'int' })
  refreshAbsoluteDays!: number

  @Column({ name: 'refresh_idle_days', type: 'int' })
  refreshIdleDays!: number

  @Column({ name: 'max_failed_login_attempts', type: 'int' })
  maxFailedLoginAttempts!: number

  @Column({ name: 'lockout_minutes', type: 'int' })
  lockoutMinutes!: number

  @Column({ name: 'require_step_up_for_money', type: 'boolean' })
  requireStepUpForMoney!: boolean

  @Column({ name: 'allow_passkeys', type: 'boolean' })
  allowPasskeys!: boolean

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'updated_by' })
  updatedUser!: User | null

}
