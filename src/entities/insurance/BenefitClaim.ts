import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Member } from '../core/Member'
import { MemberCoverage } from '../insurance/MemberCoverage'
import { InsuranceClaimStatus } from '../enums'

@Entity({ schema: 'insurance', name: 'benefit_claims' })
export class BenefitClaim {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'claim_number', type: 'varchar', length: 36 })
  claimNumber!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'coverage_id', type: 'uuid' })
  coverageId!: string

  @Column({ name: 'claim_type', type: 'varchar', length: 30 })
  claimType!: string

  @Column({ name: 'occurred_on', type: 'date' })
  occurredOn!: string

  @Column({ name: 'reported_on', type: 'date' })
  reportedOn!: string

  @Column({ name: 'requested_amount', type: 'numeric', precision: 18, scale: 2, nullable: true })
  requestedAmount!: string | null

  @Column({ name: 'approved_amount', type: 'numeric', precision: 18, scale: 2, nullable: true })
  approvedAmount!: string | null

  @Column({ name: 'status', type: 'enum', enum: InsuranceClaimStatus, enumName: 'insurance.claim_status' })
  status!: InsuranceClaimStatus

  @Column({ name: 'reason', type: 'text', nullable: true })
  reason!: string | null

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => MemberCoverage)
  @JoinColumn({ name: 'coverage_id' })
  coverage!: MemberCoverage

  @ManyToOne(() => User)
  @JoinColumn({ name: 'created_by' })
  createdUser!: User

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'decided_by' })
  decidedUser!: User | null

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

}
