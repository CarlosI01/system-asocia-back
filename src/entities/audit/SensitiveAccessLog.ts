import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Member } from '../core/Member'

@Entity({ schema: 'audit', name: 'sensitive_access_log' })
export class SensitiveAccessLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'actor_user_id', type: 'uuid' })
  actorUserId!: string

  @Column({ name: 'target_member_id', type: 'uuid', nullable: true })
  targetMemberId!: string | null

  @Column({ name: 'resource_type', type: 'varchar', length: 60 })
  resourceType!: string

  @Column({ name: 'resource_id', type: 'uuid', nullable: true })
  resourceId!: string | null

  @Column({ name: 'action', type: 'varchar', length: 30 })
  action!: string

  @Column({ name: 'justification', type: 'varchar', length: 200, nullable: true })
  justification!: string | null

  @Column({ name: 'request_id', type: 'uuid', nullable: true })
  requestId!: string | null

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date

  @ManyToOne(() => User)
  @JoinColumn({ name: 'actor_user_id' })
  actorUser!: User

  @ManyToOne(() => Member, { nullable: true })
  @JoinColumn({ name: 'target_member_id' })
  targetMember!: Member | null

}
