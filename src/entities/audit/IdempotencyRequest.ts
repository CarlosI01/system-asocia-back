import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Association } from '../core/Association'

@Entity({ schema: 'audit', name: 'idempotency_requests' })
export class IdempotencyRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null

  @Column({ name: 'operation', type: 'varchar', length: 70 })
  operation!: string

  @Column({ name: 'key_hmac', type: 'char', length: 64 })
  keyHmac!: string

  @Column({ name: 'request_hmac', type: 'char', length: 64 })
  requestHmac!: string

  @Column({ name: 'status', type: 'varchar', length: 24 })
  status!: string

  @Column({ name: 'result_resource_id', type: 'uuid', nullable: true })
  resultResourceId!: string | null

  @Column({ name: 'response_status', type: 'smallint', nullable: true })
  responseStatus!: number | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt!: Date | null

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'actor_user_id' })
  actorUser!: User | null

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

}
