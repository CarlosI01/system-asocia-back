import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { InterestAccrual } from '../credit/InterestAccrual'
import { LoanInstallment } from '../credit/LoanInstallment'
import { PaymentReceipt } from '../finance/PaymentReceipt'
import { Fine } from '../governance/Fine'
import { PremiumObligation } from '../insurance/PremiumObligation'
import { ContributionDue } from '../savings/ContributionDue'

@Entity({ schema: 'finance', name: 'payment_allocations' })
export class PaymentAllocation {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'receipt_id', type: 'uuid' })
  receiptId!: string

  @Column({ name: 'contribution_due_id', type: 'uuid', nullable: true })
  contributionDueId!: string | null

  @Column({ name: 'loan_installment_id', type: 'uuid', nullable: true })
  loanInstallmentId!: string | null

  @Column({ name: 'premium_obligation_id', type: 'uuid', nullable: true })
  premiumObligationId!: string | null

  @Column({ name: 'fine_id', type: 'uuid', nullable: true })
  fineId!: string | null

  @Column({ name: 'interest_accrual_id', type: 'uuid', nullable: true })
  interestAccrualId!: string | null

  @Column({ name: 'applied_amount', type: 'numeric', precision: 18, scale: 2 })
  appliedAmount!: string

  @Column({ name: 'principal_component', type: 'numeric', precision: 18, scale: 2 })
  principalComponent!: string

  @Column({ name: 'interest_component', type: 'numeric', precision: 18, scale: 2 })
  interestComponent!: string

  @Column({ name: 'penalty_component', type: 'numeric', precision: 18, scale: 2 })
  penaltyComponent!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => ContributionDue, { nullable: true })
  @JoinColumn({ name: 'contribution_due_id' })
  contributionDue!: ContributionDue | null

  @ManyToOne(() => Fine, { nullable: true })
  @JoinColumn({ name: 'fine_id' })
  fine!: Fine | null

  @ManyToOne(() => InterestAccrual, { nullable: true })
  @JoinColumn({ name: 'interest_accrual_id' })
  interestAccrual!: InterestAccrual | null

  @ManyToOne(() => LoanInstallment, { nullable: true })
  @JoinColumn({ name: 'loan_installment_id' })
  loanInstallment!: LoanInstallment | null

  @ManyToOne(() => PremiumObligation, { nullable: true })
  @JoinColumn({ name: 'premium_obligation_id' })
  premiumObligation!: PremiumObligation | null

  @ManyToOne(() => PaymentReceipt)
  @JoinColumn({ name: 'receipt_id' })
  receipt!: PaymentReceipt

}
