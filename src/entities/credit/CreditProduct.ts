import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Association } from '../core/Association'

@Entity({ schema: 'credit', name: 'credit_products' })
export class CreditProduct {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'code', type: 'varchar', length: 40 })
  code!: string

  @Column({ name: 'name', type: 'varchar', length: 120 })
  name!: string

  @Column({ name: 'description', type: 'text', nullable: true })
  description!: string | null

  @Column({ name: 'active', type: 'boolean' })
  active!: boolean

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

}
