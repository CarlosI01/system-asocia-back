import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm'
import { User } from '../auth/User'

@Entity({ schema: 'auth', name: 'password_credentials' })
export class PasswordCredential {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string

  @Column({ name: 'password_hash', type: 'varchar', length: 255 })
  passwordHash!: string

  @Column({ name: 'changed_at', type: 'timestamptz' })
  changedAt!: Date

  @Column({ name: 'must_reset', type: 'boolean' })
  mustReset!: boolean

  @ManyToOne(() => User)
  @JoinColumn({ name: 'user_id' })
  user!: User

}
