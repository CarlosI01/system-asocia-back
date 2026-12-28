import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  VersionColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { CreditPolicyVersion } from '../credit/CreditPolicyVersion'
import { LoanApplication } from '../credit/LoanApplication'
import { Disbursement } from '../finance/Disbursement'
import { Fund } from '../finance/Fund'
import { CreditLoanStatus } from '../enums'

@Entity({ schema: 'credit', name: 'loans' })
export class Loan {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'loan_number', type: 'varchar', length: 32 })
  loanNumber!: string

  @Column({ name: 'application_id', type: 'uuid' })
  applicationId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'policy_version_id', type: 'uuid' })
  policyVersionId!: string

  @Column({ name: 'fund_id', type: 'uuid' })
  fundId!: string

  @Column({ name: 'disbursement_id', type: 'uuid', nullable: true })
  disbursementId!: string | null

  @Column({ name: 'principal_original', type: 'numeric', precision: 18, scale: 2 })
  principalOriginal!: string

  @Column({ name: 'principal_outstanding', type: 'numeric', precision: 18, scale: 2 })
  principalOutstanding!: string

  @Column({ name: 'interest_outstanding', type: 'numeric', precision: 18, scale: 2 })
  interestOutstanding!: string

  @Column({ name: 'interest_rate_percent', type: 'numeric', precision: 12, scale: 6 })
  interestRatePercent!: string

  /** Tasa mensual (%) congelada desde Configuraciones al crear este crédito. */
  @Column({ name: 'tasa_interes_aplicada', type: 'numeric', precision: 12, scale: 6 })
  tasaInteresAplicada!: string

  @Column({ name: 'rate_period', type: 'varchar', length: 12 })
  ratePeriod!: string

  @Column({ name: 'rate_convention', type: 'varchar', length: 24 })
  rateConvention!: string

  @Column({ name: 'amortization_method', type: 'varchar', length: 30 })
  amortizationMethod!: string

  @Column({ name: 'payment_frequency_months', type: 'int' })
  paymentFrequencyMonths!: number

  @Column({ name: 'term_months', type: 'int' })
  termMonths!: number

  @Column({ name: 'status', type: 'enum', enum: CreditLoanStatus, enumName: 'credit.loan_status' })
  status!: CreditLoanStatus

  @Column({ name: 'modalidad_pago', type: 'varchar', length: 30, default: 'CAPITAL_MAS_INTERES' })
  modalidadPago!: string

  @Column({ name: 'disbursed_on', type: 'date', nullable: true })
  disbursedOn!: string | null

  @Column({ name: 'maturity_on', type: 'date', nullable: true })
  maturityOn!: string | null

  @Column({ name: 'schedule_version', type: 'int' })
  scheduleVersion!: number

  @VersionColumn({ name: 'version' })
  version!: number

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => LoanApplication)
  @JoinColumn({ name: 'application_id' })
  application!: LoanApplication

  @ManyToOne(() => Disbursement, { nullable: true })
  @JoinColumn({ name: 'disbursement_id' })
  disbursement!: Disbursement | null

  @ManyToOne(() => Fund)
  @JoinColumn({ name: 'fund_id' })
  fund!: Fund

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => CreditPolicyVersion)
  @JoinColumn({ name: 'policy_version_id' })
  policyVersion!: CreditPolicyVersion

}
