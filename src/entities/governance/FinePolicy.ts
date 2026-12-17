import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  VersionColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Association } from '../core/Association'

@Entity({ schema: 'governance', name: 'fine_policies' })
export class FinePolicy {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @VersionColumn({ name: 'version' })
  version!: number

  @Column({ name: 'enabled', type: 'boolean' })
  enabled!: boolean

  @Column({ name: 'fine_amount', type: 'numeric', precision: 18, scale: 2 })
  fineAmount!: string

  @Column({ name: 'mandatory_meeting_types', type: 'jsonb' })
  mandatoryMeetingTypes!: unknown

  @Column({ name: 'justification_days', type: 'int' })
  justificationDays!: number

  @Column({ name: 'requires_approval', type: 'boolean' })
  requiresApproval!: boolean

  @Column({ name: 'effective_from', type: 'date' })
  effectiveFrom!: string

  @Column({ name: 'effective_to', type: 'date', nullable: true })
  effectiveTo!: string | null

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'approved_by' })
  approvedUser!: User | null

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

}
