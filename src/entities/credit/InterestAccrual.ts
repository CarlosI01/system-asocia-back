import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Loan } from '../credit/Loan'
import { LoanInstallment } from '../credit/LoanInstallment'
import { JournalEntry } from '../finance/JournalEntry'

@Entity({ schema: 'credit', name: 'interest_accruals' })
export class InterestAccrual {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'loan_id', type: 'uuid' })
  loanId!: string

  @Column({ name: 'installment_id', type: 'uuid', nullable: true })
  installmentId!: string | null

  @Column({ name: 'accrual_kind', type: 'varchar', length: 25 })
  accrualKind!: string

  @Column({ name: 'period_start', type: 'date' })
  periodStart!: string

  @Column({ name: 'period_end', type: 'date' })
  periodEnd!: string

  @Column({ name: 'due_on', type: 'date' })
  dueOn!: string

  @Column({ name: 'opening_principal', type: 'numeric', precision: 18, scale: 2 })
  openingPrincipal!: string

  @Column({ name: 'rate_applied_percent', type: 'numeric', precision: 12, scale: 6 })
  rateAppliedPercent!: string

  @Column({ name: 'accrued_amount', type: 'numeric', precision: 18, scale: 2 })
  accruedAmount!: string

  @Column({ name: 'paid_amount', type: 'numeric', precision: 18, scale: 2 })
  paidAmount!: string

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status!: string

  @Column({ name: 'posted_entry_id', type: 'uuid', nullable: true })
  postedEntryId!: string | null

  @Column({ name: 'reversed_by_id', type: 'uuid', nullable: true })
  reversedById!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => LoanInstallment, { nullable: true })
  @JoinColumn({ name: 'installment_id' })
  installment!: LoanInstallment | null

  @ManyToOne(() => Loan)
  @JoinColumn({ name: 'loan_id' })
  loan!: Loan

  @ManyToOne(() => JournalEntry, { nullable: true })
  @JoinColumn({ name: 'posted_entry_id' })
  postedEntry!: JournalEntry | null

  @ManyToOne(() => InterestAccrual, { nullable: true })
  @JoinColumn({ name: 'reversed_by_id' })
  reversedBy!: InterestAccrual | null

}
