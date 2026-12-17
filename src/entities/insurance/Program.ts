import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Association } from '../core/Association'
import { Fund } from '../finance/Fund'

@Entity({ schema: 'insurance', name: 'programs' })
export class Program {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'fund_id', type: 'uuid' })
  fundId!: string

  @Column({ name: 'code', type: 'varchar', length: 40 })
  code!: string

  @Column({ name: 'name', type: 'varchar', length: 140 })
  name!: string

  @Column({ name: 'coverage_kind', type: 'varchar', length: 35 })
  coverageKind!: string

  @Column({ name: 'administrator_type', type: 'varchar', length: 20 })
  administratorType!: string

  @Column({ name: 'insurer_name', type: 'varchar', length: 160, nullable: true })
  insurerName!: string | null

  @Column({ name: 'active', type: 'boolean' })
  active!: boolean

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => Fund)
  @JoinColumn({ name: 'fund_id' })
  fund!: Fund

}
