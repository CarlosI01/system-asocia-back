import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { File } from '../documents/File'
import { Meeting } from '../governance/Meeting'

@Entity({ schema: 'governance', name: 'meeting_documents' })
export class MeetingDocument {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'meeting_id', type: 'uuid' })
  meetingId!: string

  @Column({ name: 'file_id', type: 'uuid' })
  fileId!: string

  @Column({ name: 'visible_to_invitees', type: 'boolean' })
  visibleToInvitees!: boolean

  @ManyToOne(() => File)
  @JoinColumn({ name: 'file_id' })
  file!: File

  @ManyToOne(() => Meeting)
  @JoinColumn({ name: 'meeting_id' })
  meeting!: Meeting

}
