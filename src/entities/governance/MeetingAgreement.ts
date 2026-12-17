import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { Meeting } from '../governance/Meeting'

@Entity({ schema: 'governance', name: 'meeting_agreements' })
export class MeetingAgreement {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId!: string

  @Column({ name: 'title', type: 'varchar', length: 180 })
  title!: string

  @Column({ name: 'detail', type: 'text', nullable: true })
  detail!: string | null

  @Column({ name: 'responsible_member_id', type: 'uuid', nullable: true })
  responsibleMemberId!: string | null

  @Column({ name: 'due_on', type: 'date', nullable: true })
  dueOn!: string | null

  @Column({ name: 'status', type: 'varchar', length: 24 })
  status!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Meeting)
  @JoinColumn({ name: 'meeting_id' })
  meeting!: Meeting

  @ManyToOne(() => Member, { nullable: true })
  @JoinColumn({ name: 'responsible_member_id' })
  responsibleMember!: Member | null

}
