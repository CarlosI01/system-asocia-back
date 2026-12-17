import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Disbursement } from '../finance/Disbursement'
import { Fund } from '../finance/Fund'

@Entity({ schema: 'finance', name: 'expense_requests' })
export class ExpenseRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'fund_id', type: 'uuid' })
  fundId!: string

  @Column({ name: 'category', type: 'varchar', length: 70 })
  category!: string

  @Column({ name: 'purpose', type: 'text' })
  purpose!: string

  @Column({ name: 'amount', type: 'numeric', precision: 18, scale: 2 })
  amount!: string

  @Column({ name: 'status', type: 'varchar', length: 24 })
  status!: string

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy!: string

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null

  @Column({ name: 'disbursement_id', type: 'uuid', nullable: true })
  disbursementId!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'approved_by' })
  approvedUser!: User | null

  @ManyToOne(() => Disbursement, { nullable: true })
  @JoinColumn({ name: 'disbursement_id' })
  disbursement!: Disbursement | null

  @ManyToOne(() => Fund)
  @JoinColumn({ name: 'fund_id' })
  fund!: Fund

  @ManyToOne(() => User)
  @JoinColumn({ name: 'requested_by' })
  requestedUser!: User

}
