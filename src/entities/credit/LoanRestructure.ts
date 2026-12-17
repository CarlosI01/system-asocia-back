import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Loan } from '../credit/Loan'

@Entity({ schema: 'credit', name: 'loan_restructures' })
export class LoanRestructure {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'loan_id', type: 'uuid' })
  loanId!: string

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy!: string

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null

  @Column({ name: 'old_schedule_version', type: 'int' })
  oldScheduleVersion!: number

  @Column({ name: 'new_schedule_version', type: 'int', nullable: true })
  newScheduleVersion!: number | null

  @Column({ name: 'old_terms_snapshot', type: 'jsonb' })
  oldTermsSnapshot!: unknown

  @Column({ name: 'new_terms_snapshot', type: 'jsonb' })
  newTermsSnapshot!: unknown

  @Column({ name: 'reason', type: 'text' })
  reason!: string

  @Column({ name: 'status', type: 'varchar', length: 25 })
  status!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'approved_by' })
  approvedUser!: User | null

  @ManyToOne(() => Loan)
  @JoinColumn({ name: 'loan_id' })
  loan!: Loan

  @ManyToOne(() => User)
  @JoinColumn({ name: 'requested_by' })
  requestedUser!: User

}
