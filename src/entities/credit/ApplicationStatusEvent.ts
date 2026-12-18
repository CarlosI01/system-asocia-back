import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { LoanApplication } from '../credit/LoanApplication'
import { CreditApplicationStatus } from '../enums'

@Entity({ schema: 'credit', name: 'application_status_events' })
export class ApplicationStatusEvent {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'application_id', type: 'uuid' })
  applicationId!: string

  @Column({ name: 'from_status', type: 'enum', enum: CreditApplicationStatus, enumName: 'credit.application_status', nullable: true })
  fromStatus!: CreditApplicationStatus | null

  @Column({ name: 'to_status', type: 'enum', enum: CreditApplicationStatus, enumName: 'credit.application_status' })
  toStatus!: CreditApplicationStatus

  @Column({ name: 'action', type: 'varchar', length: 50 })
  action!: string

  @Column({ name: 'actor_user_id', type: 'uuid' })
  actorUserId!: string

  @Column({ name: 'actor_role', type: 'varchar', length: 80, nullable: true })
  actorRole!: string | null

  @Column({ name: 'public_note', type: 'text', nullable: true })
  publicNote!: string | null

  @Column({ name: 'private_note', type: 'text', nullable: true })
  privateNote!: string | null

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date

  @ManyToOne(() => User)
  @JoinColumn({ name: 'actor_user_id' })
  actorUser!: User

  @ManyToOne(() => LoanApplication)
  @JoinColumn({ name: 'application_id' })
  application!: LoanApplication

}
