import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm'

@Entity({ schema: 'core', name: 'persons' })
export class Person {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'given_names', type: 'varchar', length: 140 })
  givenNames!: string

  @Column({ name: 'family_names', type: 'varchar', length: 140 })
  familyNames!: string

  @Column({ name: 'birth_date', type: 'date', nullable: true })
  birthDate!: string | null

  @Column({ name: 'identity_type', type: 'varchar', length: 24, nullable: true })
  identityType!: string | null

  @Column({ name: 'identity_ciphertext', type: 'bytea', nullable: true })
  identityCiphertext!: Buffer | null

  @Column({ name: 'identity_lookup_hmac', type: 'char', length: 64, nullable: true })
  identityLookupHmac!: string | null

  @Column({ name: 'identity_last4', type: 'char', length: 4, nullable: true })
  identityLast4!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

}
