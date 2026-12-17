import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Member } from '../core/Member'
import { CoreMemberStatus } from '../enums'

@Entity({ schema: 'core', name: 'member_status_events' })
export class MemberStatusEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'from_status', type: 'enum', enum: CoreMemberStatus, enumName: 'core.member_status', nullable: true })
  fromStatus!: CoreMemberStatus | null

  @Column({ name: 'to_status', type: 'enum', enum: CoreMemberStatus, enumName: 'core.member_status' })
  toStatus!: CoreMemberStatus

  @Column({ name: 'reason', type: 'varchar', length: 180 })
  reason!: string

  @Column({ name: 'contribution_misses_at_decision', type: 'int', nullable: true })
  contributionMissesAtDecision!: number | null

  @Column({ name: 'effective_on', type: 'date' })
  effectiveOn!: string

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date

  @Column({ name: 'note', type: 'text', nullable: true })
  note!: string | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'decided_by' })
  decidedUser!: User | null

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

}
