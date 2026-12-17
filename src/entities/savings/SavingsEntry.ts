import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { JournalLine } from '../finance/JournalLine'
import { PaymentAllocation } from '../finance/PaymentAllocation'
import { MemberSavingsAccount } from '../savings/MemberSavingsAccount'

@Entity({ schema: 'savings', name: 'savings_entries' })
export class SavingsEntry {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'savings_account_id', type: 'uuid' })
  savingsAccountId!: string

  @Column({ name: 'payment_allocation_id', type: 'uuid', nullable: true })
  paymentAllocationId!: string | null

  @Column({ name: 'journal_line_id', type: 'uuid', nullable: true })
  journalLineId!: string | null

  @Column({ name: 'movement_type', type: 'varchar', length: 40 })
  movementType!: string

  @Column({ name: 'signed_amount', type: 'numeric', precision: 18, scale: 2 })
  signedAmount!: string

  @Column({ name: 'value_date', type: 'date' })
  valueDate!: string

  @Column({ name: 'recognized_at', type: 'timestamptz' })
  recognizedAt!: Date

  @Column({ name: 'note', type: 'text', nullable: true })
  note!: string | null

  @ManyToOne(() => JournalLine, { nullable: true })
  @JoinColumn({ name: 'journal_line_id' })
  journalLine!: JournalLine | null

  @ManyToOne(() => PaymentAllocation, { nullable: true })
  @JoinColumn({ name: 'payment_allocation_id' })
  paymentAllocation!: PaymentAllocation | null

  @ManyToOne(() => MemberSavingsAccount)
  @JoinColumn({ name: 'savings_account_id' })
  savingsAccount!: MemberSavingsAccount

}
