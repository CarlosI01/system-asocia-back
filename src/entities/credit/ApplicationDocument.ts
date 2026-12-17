import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { LoanApplication } from '../credit/LoanApplication'
import { File } from '../documents/File'

@Entity({ schema: 'credit', name: 'application_documents' })
export class ApplicationDocument {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'application_id', type: 'uuid' })
  applicationId!: string

  @Column({ name: 'file_id', type: 'uuid', nullable: true })
  fileId!: string | null

  @Column({ name: 'document_type', type: 'varchar', length: 80 })
  documentType!: string

  @Column({ name: 'reference', type: 'varchar', length: 160, nullable: true })
  reference!: string | null

  @Column({ name: 'notes', type: 'text', nullable: true })
  notes!: string | null

  @Column({ name: 'registered_by', type: 'uuid', nullable: true })
  registeredBy!: string | null

  @Column({ name: 'registered_at', type: 'timestamptz' })
  registeredAt!: Date

  @Column({ name: 'review_status', type: 'varchar', length: 25 })
  reviewStatus!: string

  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy!: string | null

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt!: Date | null

  @ManyToOne(() => LoanApplication)
  @JoinColumn({ name: 'application_id' })
  application!: LoanApplication

  @ManyToOne(() => File, { nullable: true })
  @JoinColumn({ name: 'file_id' })
  file!: File | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'reviewed_by' })
  reviewedUser!: User | null

}
