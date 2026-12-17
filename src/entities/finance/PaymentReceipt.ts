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
import { Member } from '../core/Member'
import { Fund } from '../finance/Fund'
import { JournalEntry } from '../finance/JournalEntry'
import { FinancePaymentStatus } from '../enums'

@Entity({ schema: 'finance', name: 'payment_receipts' })
export class PaymentReceipt {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'fund_id', type: 'uuid' })
  fundId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'receipt_number', type: 'varchar', length: 40 })
  receiptNumber!: string

  @Column({ name: 'payment_kind', type: 'varchar', length: 20 })
  paymentKind!: string

  @Column({ name: 'gross_amount', type: 'numeric', precision: 18, scale: 2 })
  grossAmount!: string

  @Column({ name: 'payment_method', type: 'varchar', length: 24 })
  paymentMethod!: string

  @Column({ name: 'medio_pago', type: 'varchar', length: 16, default: 'EFECTIVO' })
  medioPago!: string

  @Column({ name: 'capital_amount', type: 'numeric', precision: 18, scale: 2, default: 0 })
  capitalAmount!: string

  @Column({ name: 'interest_amount', type: 'numeric', precision: 18, scale: 2, default: 0 })
  interestAmount!: string

  @Column({ name: 'penalty_amount', type: 'numeric', precision: 18, scale: 2, default: 0 })
  penaltyAmount!: string

  @Column({ name: 'admin_fee_amount', type: 'numeric', precision: 18, scale: 2, default: 0 })
  adminFeeAmount!: string

  @Column({ name: 'external_reference', type: 'varchar', length: 120, nullable: true })
  externalReference!: string | null

  @Column({ name: 'received_on', type: 'date' })
  receivedOn!: string

  @Column({ name: 'status', type: 'enum', enum: FinancePaymentStatus, enumName: 'finance.payment_status' })
  status!: FinancePaymentStatus

  @Column({ name: 'received_by', type: 'uuid', nullable: true })
  receivedBy!: string | null

  @Column({ name: 'confirmed_by', type: 'uuid', nullable: true })
  confirmedBy!: string | null

  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true })
  confirmedAt!: Date | null

  @Column({ name: 'reversal_of_id', type: 'uuid', nullable: true })
  reversalOfId!: string | null

  @Column({ name: 'journal_entry_id', type: 'uuid', nullable: true })
  journalEntryId!: string | null

  @Column({ name: 'idempotency_key_hmac', type: 'char', length: 64, nullable: true })
  idempotencyKeyHmac!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'confirmed_by' })
  confirmedUser!: User | null

  @ManyToOne(() => Fund)
  @JoinColumn({ name: 'fund_id' })
  fund!: Fund

  @ManyToOne(() => JournalEntry, { nullable: true })
  @JoinColumn({ name: 'journal_entry_id' })
  journalEntry!: JournalEntry | null

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'received_by' })
  receivedUser!: User | null

  @ManyToOne(() => PaymentReceipt, { nullable: true })
  @JoinColumn({ name: 'reversal_of_id' })
  reversalOf!: PaymentReceipt | null

}
