import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Person } from '../core/Person'

@Entity({ schema: 'core', name: 'person_contacts' })
export class PersonContact {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'person_id', type: 'uuid' })
  personId!: string

  @Column({ name: 'kind', type: 'varchar', length: 20 })
  kind!: string

  @Column({ name: 'value_ciphertext', type: 'bytea' })
  valueCiphertext!: Buffer

  @Column({ name: 'lookup_hmac', type: 'char', length: 64, nullable: true })
  lookupHmac!: string | null

  @Column({ name: 'verified_at', type: 'timestamptz', nullable: true })
  verifiedAt!: Date | null

  @Column({ name: 'is_primary', type: 'boolean' })
  isPrimary!: boolean

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Person)
  @JoinColumn({ name: 'person_id' })
  person!: Person

}
