import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Association } from '../core/Association'
import { Member } from '../core/Member'
import { File } from '../documents/File'
import { Loan } from './Loan'
import { LoanInstallment } from './LoanInstallment'

@Entity({ schema: 'credit', name: 'payment_extension_requests' })
export class PaymentExtensionRequest {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'loan_id', type: 'uuid' })
  loanId!: string

  @Column({ name: 'installment_id', type: 'uuid' })
  installmentId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'reason', type: 'text' })
  reason!: string

  @Column({ name: 'document_file_id', type: 'uuid', nullable: true })
  documentFileId!: string | null

  @Column({ name: 'document_reference', type: 'varchar', length: 160, nullable: true })
  documentReference!: string | null

  @Column({ name: 'requested_due_on', type: 'date', nullable: true })
  requestedDueOn!: string | null

  @Column({ name: 'status', type: 'varchar', length: 20, default: 'pendiente' })
  status!: string

  @Column({ name: 'requested_by', type: 'uuid', nullable: true })
  requestedBy!: string | null

  @CreateDateColumn({ name: 'requested_at', type: 'timestamptz' })
  requestedAt!: Date

  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy!: string | null

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt!: Date | null

  @Column({ name: 'review_note', type: 'text', nullable: true })
  reviewNote!: string | null

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => Loan)
  @JoinColumn({ name: 'loan_id' })
  loan!: Loan

  @ManyToOne(() => LoanInstallment)
  @JoinColumn({ name: 'installment_id' })
  installment!: LoanInstallment

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => File, { nullable: true })
  @JoinColumn({ name: 'document_file_id' })
  documentFile!: File | null
}
