import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Association } from '../core/Association'
import { Member } from '../core/Member'
import { Meeting } from '../governance/Meeting'

@Entity({ schema: 'governance', name: 'activities' })
export class Activity {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'meeting_id', type: 'uuid', nullable: true })
  meetingId!: string | null

  @Column({ name: 'title', type: 'varchar', length: 180 })
  title!: string

  @Column({ name: 'detail', type: 'text', nullable: true })
  detail!: string | null

  @Column({ name: 'owner_member_id', type: 'uuid', nullable: true })
  ownerMemberId!: string | null

  @Column({ name: 'starts_at', type: 'timestamptz', nullable: true })
  startsAt!: Date | null

  @Column({ name: 'due_at', type: 'timestamptz', nullable: true })
  dueAt!: Date | null

  @Column({ name: 'priority', type: 'varchar', length: 20 })
  priority!: string

  @Column({ name: 'status', type: 'varchar', length: 25 })
  status!: string

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => User)
  @JoinColumn({ name: 'created_by' })
  createdUser!: User

  @ManyToOne(() => Meeting, { nullable: true })
  @JoinColumn({ name: 'meeting_id' })
  meeting!: Meeting | null

  @ManyToOne(() => Member, { nullable: true })
  @JoinColumn({ name: 'owner_member_id' })
  ownerMember!: Member | null

}
