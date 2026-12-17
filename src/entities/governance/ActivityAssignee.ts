import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { Activity } from '../governance/Activity'

@Entity({ schema: 'governance', name: 'activity_assignees' })
export class ActivityAssignee {
  @PrimaryColumn({ name: 'activity_id', type: 'uuid' })
  activityId!: string

  @PrimaryColumn({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @ManyToOne(() => Activity)
  @JoinColumn({ name: 'activity_id' })
  activity!: Activity

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

}
