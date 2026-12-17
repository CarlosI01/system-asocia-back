import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Member } from '../core/Member'
import { CreditPolicyVersion } from '../credit/CreditPolicyVersion'
import { LoanApplication } from '../credit/LoanApplication'

@Entity({ schema: 'credit', name: 'eligibility_evaluations' })
export class EligibilityEvaluation {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'application_id', type: 'uuid', nullable: true })
  applicationId!: string | null

  @Column({ name: 'policy_version_id', type: 'uuid' })
  policyVersionId!: string

  @Column({ name: 'evaluated_by', type: 'uuid', nullable: true })
  evaluatedBy!: string | null

  @Column({ name: 'evaluated_at', type: 'timestamptz' })
  evaluatedAt!: Date

  @Column({ name: 'cutoff_on', type: 'date' })
  cutoffOn!: string

  @Column({ name: 'eligible', type: 'boolean' })
  eligible!: boolean

  @Column({ name: 'membership_months', type: 'int' })
  membershipMonths!: number

  @Column({ name: 'paid_contribution_periods', type: 'int' })
  paidContributionPeriods!: number

  @Column({ name: 'pending_periods', type: 'int' })
  pendingPeriods!: number

  @Column({ name: 'counted_misses', type: 'int' })
  countedMisses!: number

  @Column({ name: 'active_loans', type: 'int' })
  activeLoans!: number

  @Column({ name: 'credit_history', type: 'varchar', length: 24 })
  creditHistory!: string

  @Column({ name: 'monthly_net_capacity', type: 'numeric', precision: 18, scale: 2, nullable: true })
  monthlyNetCapacity!: string | null

  @Column({ name: 'max_by_savings', type: 'numeric', precision: 18, scale: 2, nullable: true })
  maxBySavings!: string | null

  @Column({ name: 'max_by_capacity', type: 'numeric', precision: 18, scale: 2, nullable: true })
  maxByCapacity!: string | null

  @Column({ name: 'max_by_history', type: 'numeric', precision: 18, scale: 2, nullable: true })
  maxByHistory!: string | null

  @Column({ name: 'final_maximum', type: 'numeric', precision: 18, scale: 2, nullable: true })
  finalMaximum!: string | null

  @Column({ name: 'reasons', type: 'jsonb' })
  reasons!: unknown

  @Column({ name: 'inputs_snapshot', type: 'jsonb' })
  inputsSnapshot!: unknown

  @ManyToOne(() => LoanApplication, { nullable: true })
  @JoinColumn({ name: 'application_id' })
  application!: LoanApplication | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'evaluated_by' })
  evaluatedUser!: User | null

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => CreditPolicyVersion)
  @JoinColumn({ name: 'policy_version_id' })
  policyVersion!: CreditPolicyVersion

}
