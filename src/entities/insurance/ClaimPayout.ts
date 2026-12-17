import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Loan } from '../credit/Loan'
import { Disbursement } from '../finance/Disbursement'
import { Beneficiary } from '../insurance/Beneficiary'
import { BenefitClaim } from '../insurance/BenefitClaim'

@Entity({ schema: 'insurance', name: 'claim_payouts' })
export class ClaimPayout {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'claim_id', type: 'uuid' })
  claimId!: string

  @Column({ name: 'beneficiary_id', type: 'uuid', nullable: true })
  beneficiaryId!: string | null

  @Column({ name: 'related_loan_id', type: 'uuid', nullable: true })
  relatedLoanId!: string | null

  @Column({ name: 'disbursement_id', type: 'uuid', nullable: true })
  disbursementId!: string | null

  @Column({ name: 'amount', type: 'numeric', precision: 18, scale: 2 })
  amount!: string

  @Column({ name: 'status', type: 'varchar', length: 24 })
  status!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Beneficiary, { nullable: true })
  @JoinColumn({ name: 'beneficiary_id' })
  beneficiary!: Beneficiary | null

  @ManyToOne(() => BenefitClaim)
  @JoinColumn({ name: 'claim_id' })
  claim!: BenefitClaim

  @ManyToOne(() => Disbursement, { nullable: true })
  @JoinColumn({ name: 'disbursement_id' })
  disbursement!: Disbursement | null

  @ManyToOne(() => Loan, { nullable: true })
  @JoinColumn({ name: 'related_loan_id' })
  relatedLoan!: Loan | null

}
