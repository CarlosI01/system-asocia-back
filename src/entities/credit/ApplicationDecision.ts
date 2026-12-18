import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { LoanApplication } from '../credit/LoanApplication'

@Entity({ schema: 'credit', name: 'application_decisions' })
export class ApplicationDecision {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'application_id', type: 'uuid' })
  applicationId!: string

  @Column({ name: 'decided_by', type: 'uuid' })
  decidedBy!: string

  @Column({ name: 'decision', type: 'varchar', length: 20 })
  decision!: string

  @Column({ name: 'stage', type: 'varchar', length: 20, default: 'legacy' })
  stage!: string

  @Column({ name: 'actor_role', type: 'varchar', length: 80, nullable: true })
  actorRole!: string | null

  @Column({ name: 'amount_approved', type: 'numeric', precision: 18, scale: 2, nullable: true })
  amountApproved!: string | null

  @Column({ name: 'reason', type: 'text' })
  reason!: string

  @Column({ name: 'decided_at', type: 'timestamptz' })
  decidedAt!: Date

  @ManyToOne(() => LoanApplication)
  @JoinColumn({ name: 'application_id' })
  application!: LoanApplication

  @ManyToOne(() => User)
  @JoinColumn({ name: 'decided_by' })
  decidedUser!: User

}
