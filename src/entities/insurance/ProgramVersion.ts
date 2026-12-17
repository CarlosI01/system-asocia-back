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
import { Program } from '../insurance/Program'

@Entity({ schema: 'insurance', name: 'program_versions' })
export class ProgramVersion {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'program_id', type: 'uuid' })
  programId!: string

  @VersionColumn({ name: 'version' })
  version!: number

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom!: string

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo!: string | null

  @Column({ name: 'premium_mode', type: 'varchar', length: 20 })
  premiumMode!: string

  @Column({ name: 'payment_trigger', type: 'varchar', length: 30 })
  paymentTrigger!: string

  @Column({ name: 'premium_amount_type', type: 'varchar', length: 20 })
  premiumAmountType!: string

  @Column({ name: 'premium_amount', type: 'numeric', precision: 18, scale: 4 })
  premiumAmount!: string

  @Column({ name: 'percentage_base', type: 'varchar', length: 25, nullable: true })
  percentageBase!: string | null

  @Column({ name: 'fixed_death_benefit', type: 'numeric', precision: 18, scale: 2, nullable: true })
  fixedDeathBenefit!: string | null

  @Column({ name: 'coverage_duration_months', type: 'int', nullable: true })
  coverageDurationMonths!: number | null

  @Column({ name: 'debt_relief_enabled', type: 'boolean' })
  debtReliefEnabled!: boolean

  @Column({ name: 'conditions', type: 'jsonb' })
  conditions!: unknown

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'approved_by' })
  approvedUser!: User | null

  @ManyToOne(() => Program)
  @JoinColumn({ name: 'program_id' })
  program!: Program

}
