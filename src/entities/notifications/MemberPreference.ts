import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm'
import { Member } from '../core/Member'

@Entity({ schema: 'notifications', name: 'member_preferences' })
export class MemberPreference {
  @PrimaryColumn({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'allow_in_app', type: 'boolean' })
  allowInApp!: boolean

  @Column({ name: 'allow_email', type: 'boolean' })
  allowEmail!: boolean

  @Column({ name: 'allow_push', type: 'boolean' })
  allowPush!: boolean

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

}
