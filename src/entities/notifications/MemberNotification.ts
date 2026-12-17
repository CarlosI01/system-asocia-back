import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Member } from '../core/Member'

@Entity({ schema: 'notifications', name: 'member_notifications' })
export class MemberNotification {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'kind', type: 'varchar', length: 50 })
  kind!: string

  @Column({ name: 'title', type: 'varchar', length: 180 })
  title!: string

  @Column({ name: 'message', type: 'text' })
  message!: string

  @Column({ name: 'related_entity_type', type: 'varchar', length: 50, nullable: true })
  relatedEntityType!: string | null

  @Column({ name: 'related_entity_id', type: 'uuid', nullable: true })
  relatedEntityId!: string | null

  @Column({ name: 'read_at', type: 'timestamptz', nullable: true })
  readAt!: Date | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

}
