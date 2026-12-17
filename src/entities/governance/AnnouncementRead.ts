import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { Announcement } from '../governance/Announcement'

@Entity({ schema: 'governance', name: 'announcement_reads' })
export class AnnouncementRead {
  @PrimaryColumn({ name: 'announcement_id', type: 'uuid' })
  announcementId!: string

  @PrimaryColumn({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'read_at', type: 'timestamptz' })
  readAt!: Date

  @ManyToOne(() => Announcement)
  @JoinColumn({ name: 'announcement_id' })
  announcement!: Announcement

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

}
