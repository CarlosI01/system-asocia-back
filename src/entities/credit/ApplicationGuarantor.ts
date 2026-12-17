import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Person } from '../core/Person'
import { LoanApplication } from '../credit/LoanApplication'

@Entity({ schema: 'credit', name: 'application_guarantors' })
export class ApplicationGuarantor {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'application_id', type: 'uuid' })
  applicationId!: string

  @Column({ name: 'person_id', type: 'uuid' })
  personId!: string

  @Column({ name: 'proposed_guarantee_amount', type: 'numeric', precision: 18, scale: 2, nullable: true })
  proposedGuaranteeAmount!: string | null

  @Column({ name: 'status', type: 'varchar', length: 25 })
  status!: string

  @Column({ name: 'verified_by', type: 'uuid', nullable: true })
  verifiedBy!: string | null

  @Column({ name: 'verified_at', type: 'timestamptz', nullable: true })
  verifiedAt!: Date | null

  @ManyToOne(() => LoanApplication)
  @JoinColumn({ name: 'application_id' })
  application!: LoanApplication

  @ManyToOne(() => Person)
  @JoinColumn({ name: 'person_id' })
  person!: Person

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'verified_by' })
  verifiedUser!: User | null

}
