import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { CashAccount } from '../finance/CashAccount'
import { Fund } from '../finance/Fund'
import { JournalEntry } from '../finance/JournalEntry'

@Entity({ schema: 'finance', name: 'disbursements' })
export class Disbursement {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'fund_id', type: 'uuid' })
  fundId!: string

  @Column({ name: 'cash_account_id', type: 'uuid' })
  cashAccountId!: string

  @Column({ name: 'kind', type: 'varchar', length: 25 })
  kind!: string

  @Column({ name: 'amount', type: 'numeric', precision: 18, scale: 2 })
  amount!: string

  @Column({ name: 'method', type: 'varchar', length: 24 })
  method!: string

  @Column({ name: 'destination_masked', type: 'varchar', length: 100, nullable: true })
  destinationMasked!: string | null

  @Column({ name: 'payment_reference', type: 'varchar', length: 120, nullable: true })
  paymentReference!: string | null

  @Column({ name: 'status', type: 'varchar', length: 24 })
  status!: string

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null

  @Column({ name: 'executed_by', type: 'uuid', nullable: true })
  executedBy!: string | null

  @Column({ name: 'executed_at', type: 'timestamptz', nullable: true })
  executedAt!: Date | null

  @Column({ name: 'journal_entry_id', type: 'uuid', nullable: true })
  journalEntryId!: string | null

  @Column({ name: 'idempotency_key_hmac', type: 'char', length: 64, nullable: true })
  idempotencyKeyHmac!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'approved_by' })
  approvedUser!: User | null

  @ManyToOne(() => CashAccount)
  @JoinColumn({ name: 'cash_account_id' })
  cashAccount!: CashAccount

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'executed_by' })
  executedUser!: User | null

  @ManyToOne(() => Fund)
  @JoinColumn({ name: 'fund_id' })
  fund!: Fund

  @ManyToOne(() => JournalEntry, { nullable: true })
  @JoinColumn({ name: 'journal_entry_id' })
  journalEntry!: JournalEntry | null

}
