import {
  Column,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm'

@Entity({ schema: 'governance', name: 'meeting_responses' })
export class MeetingRespons {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'response', type: 'varchar', length: 24 })
  response!: string

  @Column({ name: 'note', type: 'text', nullable: true })
  note!: string | null

  @Column({ name: 'responded_at', type: 'timestamptz' })
  respondedAt!: Date

}
