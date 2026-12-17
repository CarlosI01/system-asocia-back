import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Association } from '../core/Association'
import { Person } from '../core/Person'

@Entity({ schema: 'core', name: 'privacy_consents' })
export class PrivacyConsent {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'person_id', type: 'uuid' })
  personId!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'policy_version', type: 'varchar', length: 30 })
  policyVersion!: string

  @Column({ name: 'purpose_code', type: 'varchar', length: 50 })
  purposeCode!: string

  @Column({ name: 'accepted', type: 'boolean' })
  accepted!: boolean

  @Column({ name: 'captured_at', type: 'timestamptz' })
  capturedAt!: Date

  @Column({ name: 'withdrawn_at', type: 'timestamptz', nullable: true })
  withdrawnAt!: Date | null

  @Column({ name: 'source', type: 'varchar', length: 30 })
  source!: string

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => Person)
  @JoinColumn({ name: 'person_id' })
  person!: Person

}
