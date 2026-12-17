import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { MemberCoverage } from '../insurance/MemberCoverage'
import { SavingsDueStatus } from '../enums'

@Entity({ schema: 'insurance', name: 'premium_obligations' })
export class PremiumObligation {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'coverage_id', type: 'uuid' })
  coverageId!: string

  @Column({ name: 'sequence_no', type: 'int' })
  sequenceNo!: number

  @Column({ name: 'due_on', type: 'date' })
  dueOn!: string

  @Column({ name: 'amount_due', type: 'numeric', precision: 18, scale: 2 })
  amountDue!: string

  @Column({ name: 'amount_paid', type: 'numeric', precision: 18, scale: 2 })
  amountPaid!: string

  @Column({ name: 'status', type: 'enum', enum: SavingsDueStatus, enumName: 'savings.due_status' })
  status!: SavingsDueStatus

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => MemberCoverage)
  @JoinColumn({ name: 'coverage_id' })
  coverage!: MemberCoverage

}
