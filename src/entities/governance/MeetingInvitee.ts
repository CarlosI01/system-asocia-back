import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { Meeting } from '../governance/Meeting'

@Entity({ schema: 'governance', name: 'meeting_invitees' })
export class MeetingInvitee {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'invited_at', type: 'timestamptz' })
  invitedAt!: Date

  @ManyToOne(() => Meeting)
  @JoinColumn({ name: 'meeting_id' })
  meeting!: Meeting

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

}
