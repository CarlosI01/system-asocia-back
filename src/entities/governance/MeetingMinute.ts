import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { File } from '../documents/File'
import { Meeting } from '../governance/Meeting'

@Entity({ schema: 'governance', name: 'meeting_minutes' })
export class MeetingMinute {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId!: string

  @Column({ name: 'minutes_text', type: 'text' })
  minutesText!: string

  @Column({ name: 'file_id', type: 'uuid', nullable: true })
  fileId!: string | null

  @Column({ name: 'is_public_to_invitees', type: 'boolean' })
  isPublicToInvitees!: boolean

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null

  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt!: Date | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'approved_by' })
  approvedUser!: User | null

  @ManyToOne(() => File, { nullable: true })
  @JoinColumn({ name: 'file_id' })
  file!: File | null

  @ManyToOne(() => Meeting)
  @JoinColumn({ name: 'meeting_id' })
  meeting!: Meeting

}
