import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { File } from '../documents/File'

@Entity({ schema: 'governance', name: 'meeting_justifications' })
export class MeetingJustification {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'explanation', type: 'text' })
  explanation!: string

  @Column({ name: 'file_id', type: 'uuid', nullable: true })
  fileId!: string | null

  @Column({ name: 'status', type: 'varchar', length: 24 })
  status!: string

  @Column({ name: 'submitted_at', type: 'timestamptz' })
  submittedAt!: Date

  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy!: string | null

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt!: Date | null

  @Column({ name: 'review_note', type: 'text', nullable: true })
  reviewNote!: string | null

  @ManyToOne(() => File, { nullable: true })
  @JoinColumn({ name: 'file_id' })
  file!: File | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'reviewed_by' })
  reviewedUser!: User | null

}
