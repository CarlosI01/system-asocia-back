import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Member } from '../core/Member'
import { ContributionDue } from '../savings/ContributionDue'

@Entity({ schema: 'savings', name: 'contribution_miss_events' })
export class ContributionMissEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'contribution_due_id', type: 'uuid' })
  contributionDueId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'counted_on', type: 'date' })
  countedOn!: string

  @Column({ name: 'is_counted', type: 'boolean' })
  isCounted!: boolean

  @Column({ name: 'regularized_at', type: 'timestamptz', nullable: true })
  regularizedAt!: Date | null

  @Column({ name: 'resolution', type: 'varchar', length: 50, nullable: true })
  resolution!: string | null

  @Column({ name: 'recorded_by', type: 'uuid', nullable: true })
  recordedBy!: string | null

  @Column({ name: 'note', type: 'text', nullable: true })
  note!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => ContributionDue)
  @JoinColumn({ name: 'contribution_due_id' })
  contributionDue!: ContributionDue

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'recorded_by' })
  recordedUser!: User | null

}
