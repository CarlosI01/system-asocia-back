import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm'
import { Person } from '../core/Person'
import { AuthUserStatus } from '../enums'

@Entity({ schema: 'auth', name: 'users' })
export class User {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'person_id', type: 'uuid', nullable: true })
  personId!: string | null

  @Column({ name: 'username', type: 'varchar', length: 100 })
  username!: string

  @Column({ name: 'email_normalized', type: 'varchar', length: 255, nullable: true })
  emailNormalized!: string | null

  @Column({ name: 'status', type: 'enum', enum: AuthUserStatus, enumName: 'auth.user_status' })
  status!: AuthUserStatus

  @Column({ name: 'password_login_enabled', type: 'boolean' })
  passwordLoginEnabled!: boolean

  @Column({ name: 'failed_attempts', type: 'int' })
  failedAttempts!: number

  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil!: Date | null

  @Column({ name: 'credentials_changed_at', type: 'timestamptz', nullable: true })
  credentialsChangedAt!: Date | null

  @Column({ name: 'tokens_valid_after', type: 'timestamptz', nullable: true })
  tokensValidAfter!: Date | null

  @Column({ name: 'last_login_at', type: 'timestamptz', nullable: true })
  lastLoginAt!: Date | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @ManyToOne(() => Person, { nullable: true })
  @JoinColumn({ name: 'person_id' })
  person!: Person | null

}
