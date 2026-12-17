import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { JournalLine } from '../finance/JournalLine'
import { PaymentReceipt } from '../finance/PaymentReceipt'
import { ProfitDistributionBatch } from '../finance/ProfitDistributionBatch'
import { MemberSavingsAccount } from '../savings/MemberSavingsAccount'
import { SavingsEntry } from '../savings/SavingsEntry'

@Entity({ schema: 'finance', name: 'profit_distribution_allocations' })
export class ProfitDistributionAllocation {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'batch_id', type: 'uuid' })
  batchId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'savings_account_id', type: 'uuid' })
  savingsAccountId!: string

  @Column({ name: 'weighted_balance', type: 'numeric', precision: 24, scale: 4 })
  weightedBalance!: string

  @Column({ name: 'average_balance', type: 'numeric', precision: 18, scale: 2 })
  averageBalance!: string

  @Column({ name: 'weight_ratio', type: 'numeric', precision: 18, scale: 8 })
  weightRatio!: string

  @Column({ name: 'allocated_amount', type: 'numeric', precision: 18, scale: 2 })
  allocatedAmount!: string

  @Column({ name: 'receipt_id', type: 'uuid', nullable: true })
  receiptId!: string | null

  @Column({ name: 'journal_line_id', type: 'uuid', nullable: true })
  journalLineId!: string | null

  @Column({ name: 'savings_entry_id', type: 'uuid', nullable: true })
  savingsEntryId!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => ProfitDistributionBatch)
  @JoinColumn({ name: 'batch_id' })
  batch!: ProfitDistributionBatch

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => MemberSavingsAccount)
  @JoinColumn({ name: 'savings_account_id' })
  savingsAccount!: MemberSavingsAccount

  @ManyToOne(() => PaymentReceipt, { nullable: true })
  @JoinColumn({ name: 'receipt_id' })
  receipt!: PaymentReceipt | null

  @ManyToOne(() => JournalLine, { nullable: true })
  @JoinColumn({ name: 'journal_line_id' })
  journalLine!: JournalLine | null

  @ManyToOne(() => SavingsEntry, { nullable: true })
  @JoinColumn({ name: 'savings_entry_id' })
  savingsEntry!: SavingsEntry | null
}
