import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Loan } from '../credit/Loan'
import { MemberCoverage } from '../insurance/MemberCoverage'

@Entity({ schema: 'insurance', name: 'covered_loans' })
export class CoveredLoan {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'coverage_id', type: 'uuid' })
  coverageId!: string

  @Column({ name: 'loan_id', type: 'uuid' })
  loanId!: string

  @Column({ name: 'max_covered_amount', type: 'numeric', precision: 18, scale: 2, nullable: true })
  maxCoveredAmount!: string | null

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null

  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true })
  confirmedAt!: Date | null

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status!: string

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'approved_by' })
  approvedUser!: User | null

  @ManyToOne(() => MemberCoverage)
  @JoinColumn({ name: 'coverage_id' })
  coverage!: MemberCoverage

  @ManyToOne(() => Loan)
  @JoinColumn({ name: 'loan_id' })
  loan!: Loan

}
