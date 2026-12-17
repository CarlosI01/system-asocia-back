import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  VersionColumn,
} from 'typeorm'
import { Association } from '../core/Association'

@Entity({ schema: 'savings', name: 'contribution_plans' })
export class ContributionPlan {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'code', type: 'varchar', length: 40 })
  code!: string

  @VersionColumn({ name: 'version' })
  version!: number

  @Column({ name: 'amount', type: 'numeric', precision: 18, scale: 2 })
  amount!: string

  @Column({ name: 'due_day', type: 'smallint' })
  dueDay!: number

  @Column({ name: 'grace_days', type: 'smallint' })
  graceDays!: number

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom!: string

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo!: string | null

  @Column({ name: 'refundable', type: 'boolean' })
  refundable!: boolean

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

}
