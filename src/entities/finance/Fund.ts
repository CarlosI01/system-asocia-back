import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Association } from '../core/Association'

@Entity({ schema: 'finance', name: 'funds' })
export class Fund {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'code', type: 'varchar', length: 40 })
  code!: string

  @Column({ name: 'name', type: 'varchar', length: 120 })
  name!: string

  @Column({ name: 'fund_kind', type: 'varchar', length: 25 })
  fundKind!: string

  @Column({ name: 'currency', type: 'char', length: 3 })
  currency!: string

  @Column({ name: 'restricted', type: 'boolean' })
  restricted!: boolean

  @Column({ name: 'active', type: 'boolean' })
  active!: boolean

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

}
