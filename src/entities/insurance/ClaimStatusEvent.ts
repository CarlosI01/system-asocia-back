import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { BenefitClaim } from '../insurance/BenefitClaim'
import { InsuranceClaimStatus } from '../enums'

@Entity({ schema: 'insurance', name: 'claim_status_events' })
export class ClaimStatusEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'claim_id', type: 'uuid' })
  claimId!: string

  @Column({ name: 'from_status', type: 'enum', enum: InsuranceClaimStatus, enumName: 'insurance.claim_status', nullable: true })
  fromStatus!: InsuranceClaimStatus | null

  @Column({ name: 'to_status', type: 'enum', enum: InsuranceClaimStatus, enumName: 'insurance.claim_status' })
  toStatus!: InsuranceClaimStatus

  @Column({ name: 'actor_user_id', type: 'uuid' })
  actorUserId!: string

  @Column({ name: 'reason', type: 'text', nullable: true })
  reason!: string | null

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date

  @ManyToOne(() => User)
  @JoinColumn({ name: 'actor_user_id' })
  actorUser!: User

  @ManyToOne(() => BenefitClaim)
  @JoinColumn({ name: 'claim_id' })
  claim!: BenefitClaim

}
