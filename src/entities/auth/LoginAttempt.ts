import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'

@Entity({ schema: 'auth', name: 'login_attempts' })
export class LoginAttempt {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'user_id', type: 'uuid', nullable: true })
  userId!: string | null

  @Column({ name: 'identifier_hmac', type: 'char', length: 64, nullable: true })
  identifierHmac!: string | null

  @Column({ name: 'ip_hmac', type: 'char', length: 64, nullable: true })
  ipHmac!: string | null

  @Column({ name: 'success', type: 'boolean' })
  success!: boolean

  @Column({ name: 'reason_code', type: 'varchar', length: 60, nullable: true })
  reasonCode!: string | null

  @Column({ name: 'attempted_at', type: 'timestamptz' })
  attemptedAt!: Date

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'user_id' })
  user!: User | null

}
