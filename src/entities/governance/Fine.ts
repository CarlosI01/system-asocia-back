import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { FinePolicy } from '../governance/FinePolicy'
import { MeetingJustification } from '../governance/MeetingJustification'
import { GovernanceFineStatus } from '../enums'

@Entity({ schema: 'governance', name: 'fines' })
export class Fine {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'fine_policy_id', type: 'uuid' })
  finePolicyId!: string

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'justification_id', type: 'uuid', nullable: true })
  justificationId!: string | null

  @Column({ name: 'amount', type: 'numeric', precision: 18, scale: 2 })
  amount!: string

  @Column({ name: 'paid_amount', type: 'numeric', precision: 18, scale: 2 })
  paidAmount!: string

  @Column({ name: 'status', type: 'enum', enum: GovernanceFineStatus, enumName: 'governance.fine_status' })
  status!: GovernanceFineStatus

  @Column({ name: 'reason', type: 'text' })
  reason!: string

  @Column({ name: 'proposed_by', type: 'uuid' })
  proposedBy!: string

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null

  @Column({ name: 'waiver_reason', type: 'text', nullable: true })
  waiverReason!: string | null

  @Column({ name: 'payment_proof_file_id', type: 'uuid', nullable: true })
  paymentProofFileId!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'approved_by' })
  approvedUser!: User | null

  @ManyToOne(() => FinePolicy)
  @JoinColumn({ name: 'fine_policy_id' })
  finePolicy!: FinePolicy

  @ManyToOne(() => MeetingJustification, { nullable: true })
  @JoinColumn({ name: 'justification_id' })
  justification!: MeetingJustification | null

  @ManyToOne(() => User)
  @JoinColumn({ name: 'proposed_by' })
  proposedUser!: User

}
