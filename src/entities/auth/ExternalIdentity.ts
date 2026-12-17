import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'

@Entity({ schema: 'auth', name: 'external_identities' })
export class ExternalIdentity {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string

  @Column({ name: 'provider', type: 'varchar', length: 50 })
  provider!: string

  @Column({ name: 'provider_subject', type: 'varchar', length: 255 })
  providerSubject!: string

  @Column({ name: 'linked_at', type: 'timestamptz' })
  linkedAt!: Date

  @ManyToOne(() => User)
  @JoinColumn({ name: 'user_id' })
  user!: User

}
