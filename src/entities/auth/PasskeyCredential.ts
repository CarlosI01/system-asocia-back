import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'

@Entity({ schema: 'auth', name: 'passkey_credentials' })
export class PasskeyCredential {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string

  @Column({ name: 'credential_id', type: 'bytea' })
  credentialId!: Buffer

  @Column({ name: 'public_key_cose', type: 'bytea' })
  publicKeyCose!: Buffer

  @Column({ name: 'sign_count', type: 'bigint' })
  signCount!: string

  @Column({ name: 'aaguid', type: 'uuid', nullable: true })
  aaguid!: string | null

  @Column({ name: 'transports', type: 'jsonb', nullable: true })
  transports!: unknown | null

  @Column({ name: 'backup_eligible', type: 'boolean' })
  backupEligible!: boolean

  @Column({ name: 'backup_state', type: 'boolean' })
  backupState!: boolean

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @Column({ name: 'last_used_at', type: 'timestamptz', nullable: true })
  lastUsedAt!: Date | null

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null

  @ManyToOne(() => User)
  @JoinColumn({ name: 'user_id' })
  user!: User

}
