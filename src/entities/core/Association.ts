import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm'

@Entity({ schema: 'core', name: 'associations' })
export class Association {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'code', type: 'varchar', length: 24 })
  code!: string

  @Column({ name: 'legal_name', type: 'varchar', length: 180 })
  legalName!: string

  @Column({ name: 'display_name', type: 'varchar', length: 140 })
  displayName!: string

  @Column({ name: 'tax_id_ciphertext', type: 'bytea', nullable: true })
  taxIdCiphertext!: Buffer | null

  @Column({ name: 'timezone', type: 'varchar', length: 64 })
  timezone!: string

  @Column({ name: 'currency', type: 'char', length: 3 })
  currency!: string

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

}
