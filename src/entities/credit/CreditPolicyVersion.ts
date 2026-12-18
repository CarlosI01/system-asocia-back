import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  VersionColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { CreditProduct } from '../credit/CreditProduct'

@Entity({ schema: 'credit', name: 'credit_policy_versions' })
export class CreditPolicyVersion {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'product_id', type: 'uuid' })
  productId!: string

  @VersionColumn({ name: 'version' })
  version!: number

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom!: string

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo!: string | null

  @Column({ name: 'min_membership_months', type: 'int' })
  minMembershipMonths!: number

  @Column({ name: 'min_contribution_months', type: 'int' })
  minContributionMonths!: number

  @Column({ name: 'contribution_lookback_months', type: 'int' })
  contributionLookbackMonths!: number

  @Column({ name: 'max_pending_contribution_periods', type: 'int' })
  maxPendingContributionPeriods!: number

  @Column({ name: 'max_missed_contribution_periods', type: 'int' })
  maxMissedContributionPeriods!: number

  @Column({ name: 'max_active_loans', type: 'int' })
  maxActiveLoans!: number

  @Column({ name: 'min_amount', type: 'numeric', precision: 18, scale: 2 })
  minAmount!: string

  @Column({ name: 'max_amount', type: 'numeric', precision: 18, scale: 2, nullable: true })
  maxAmount!: string | null

  @Column({ name: 'modalidad_pago', type: 'varchar', length: 30, default: 'CAPITAL_MAS_INTERES' })
  modalidadPago!: string

  @Column({ name: 'min_term_months', type: 'int' })
  minTermMonths!: number

  @Column({ name: 'max_term_months', type: 'int' })
  maxTermMonths!: number

  @Column({ name: 'allowed_term_months', type: 'jsonb', nullable: true })
  allowedTermMonths!: unknown | null

  @Column({ name: 'interest_rate_percent', type: 'numeric', precision: 12, scale: 6 })
  interestRatePercent!: string

  @Column({ name: 'interest_rate_period', type: 'varchar', length: 12 })
  interestRatePeriod!: string

  @Column({ name: 'rate_convention', type: 'varchar', length: 24 })
  rateConvention!: string

  @Column({ name: 'amortization_method', type: 'varchar', length: 30 })
  amortizationMethod!: string

  @Column({ name: 'payment_frequency_months', type: 'int' })
  paymentFrequencyMonths!: number

  @Column({ name: 'limit_by_savings', type: 'boolean' })
  limitBySavings!: boolean

  @Column({ name: 'savings_multiplier', type: 'numeric', precision: 12, scale: 4, nullable: true })
  savingsMultiplier!: string | null

  @Column({ name: 'limit_by_payment_capacity', type: 'boolean' })
  limitByPaymentCapacity!: boolean

  @Column({ name: 'payment_capacity_ratio', type: 'numeric', precision: 9, scale: 6 })
  paymentCapacityRatio!: string

  @Column({ name: 'limit_by_history', type: 'boolean' })
  limitByHistory!: boolean

  @Column({ name: 'first_credit_limit_ratio', type: 'numeric', precision: 9, scale: 6 })
  firstCreditLimitRatio!: string

  @Column({ name: 'late_history_limit_ratio', type: 'numeric', precision: 9, scale: 6 })
  lateHistoryLimitRatio!: string

  @Column({ name: 'require_guarantor', type: 'boolean' })
  requireGuarantor!: boolean

  @Column({ name: 'allow_prepayment', type: 'boolean' })
  allowPrepayment!: boolean

  @Column({ name: 'block_if_loan_overdue', type: 'boolean' })
  blockIfLoanOverdue!: boolean

  @Column({ name: 'requires_separate_approval', type: 'boolean' })
  requiresSeparateApproval!: boolean

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'created_by' })
  createdUser!: User | null

  @ManyToOne(() => CreditProduct)
  @JoinColumn({ name: 'product_id' })
  product!: CreditProduct

}
