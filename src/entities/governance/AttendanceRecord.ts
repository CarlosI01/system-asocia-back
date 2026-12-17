import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm'
import { User } from '../auth/User'

@Entity({ schema: 'governance', name: 'attendance_records' })
export class AttendanceRecord {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'status', type: 'varchar', length: 25 })
  status!: string

  @Column({ name: 'note', type: 'text', nullable: true })
  note!: string | null

  @Column({ name: 'substitute_member_id', type: 'uuid', nullable: true })
  substituteMemberId!: string | null

  @Column({ name: 'justification_text', type: 'text', nullable: true })
  justificationText!: string | null

  @Column({ name: 'fine_id', type: 'uuid', nullable: true })
  fineId!: string | null

  @Column({ name: 'justification_file_id', type: 'uuid', nullable: true })
  justificationFileId!: string | null

  @Column({ name: 'recorded_by', type: 'uuid' })
  recordedBy!: string

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @ManyToOne(() => User)
  @JoinColumn({ name: 'recorded_by' })
  recordedUser!: User

}
