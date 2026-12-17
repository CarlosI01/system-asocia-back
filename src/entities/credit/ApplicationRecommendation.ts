import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { EligibilityEvaluation } from '../credit/EligibilityEvaluation'
import { LoanApplication } from '../credit/LoanApplication'

@Entity({ schema: 'credit', name: 'application_recommendations' })
export class ApplicationRecommendation {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'application_id', type: 'uuid' })
  applicationId!: string

  @Column({ name: 'evaluation_id', type: 'uuid', nullable: true })
  evaluationId!: string | null

  @Column({ name: 'recommended_by', type: 'uuid' })
  recommendedBy!: string

  @Column({ name: 'recommendation', type: 'varchar', length: 20 })
  recommendation!: string

  @Column({ name: 'recommended_amount', type: 'numeric', precision: 18, scale: 2, nullable: true })
  recommendedAmount!: string | null

  @Column({ name: 'reason', type: 'text' })
  reason!: string

  @Column({ name: 'recommended_at', type: 'timestamptz' })
  recommendedAt!: Date

  @ManyToOne(() => LoanApplication)
  @JoinColumn({ name: 'application_id' })
  application!: LoanApplication

  @ManyToOne(() => EligibilityEvaluation, { nullable: true })
  @JoinColumn({ name: 'evaluation_id' })
  evaluation!: EligibilityEvaluation | null

  @ManyToOne(() => User)
  @JoinColumn({ name: 'recommended_by' })
  recommendedUser!: User

}
