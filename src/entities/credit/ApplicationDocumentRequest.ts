import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { LoanApplication } from '../credit/LoanApplication'

@Entity({ schema: 'credit', name: 'application_document_requests' })
export class ApplicationDocumentRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'application_id', type: 'uuid' })
  applicationId!: string

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy!: string

  @Column({ name: 'document_type', type: 'varchar', length: 80 })
  documentType!: string

  @Column({ name: 'note', type: 'text', nullable: true })
  note!: string | null

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status!: string

  @Column({ name: 'requested_at', type: 'timestamptz' })
  requestedAt!: Date

  @Column({ name: 'fulfilled_at', type: 'timestamptz', nullable: true })
  fulfilledAt!: Date | null

  @ManyToOne(() => LoanApplication)
  @JoinColumn({ name: 'application_id' })
  application!: LoanApplication

  @ManyToOne(() => User)
  @JoinColumn({ name: 'requested_by' })
  requestedUser!: User

}
