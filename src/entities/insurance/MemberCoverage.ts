import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { Loan } from '../credit/Loan'
import { ProgramVersion } from '../insurance/ProgramVersion'
import { InsuranceCoverageStatus } from '../enums'

@Entity({ schema: 'insurance', name: 'member_coverages' })
export class MemberCoverage {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'program_version_id', type: 'uuid' })
  programVersionId!: string

  @Column({ name: 'related_loan_id', type: 'uuid', nullable: true })
  relatedLoanId!: string | null

  @Column({ name: 'coverage_code', type: 'varchar', length: 36 })
  coverageCode!: string

  @Column({ name: 'starts_on', type: 'date', nullable: true })
  startsOn!: string | null

  @Column({ name: 'ends_on', type: 'date', nullable: true })
  endsOn!: string | null

  @Column({ name: 'status', type: 'enum', enum: InsuranceCoverageStatus, enumName: 'insurance.coverage_status' })
  status!: InsuranceCoverageStatus

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => ProgramVersion)
  @JoinColumn({ name: 'program_version_id' })
  programVersion!: ProgramVersion

  @ManyToOne(() => Loan, { nullable: true })
  @JoinColumn({ name: 'related_loan_id' })
  relatedLoan!: Loan | null

}
