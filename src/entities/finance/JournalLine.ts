import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { Loan } from '../credit/Loan'
import { JournalEntry } from '../finance/JournalEntry'
import { LedgerAccount } from '../finance/LedgerAccount'

@Entity({ schema: 'finance', name: 'journal_lines' })
export class JournalLine {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'journal_entry_id', type: 'uuid' })
  journalEntryId!: string

  @Column({ name: 'account_id', type: 'uuid' })
  accountId!: string

  @Column({ name: 'member_id', type: 'uuid', nullable: true })
  memberId!: string | null

  @Column({ name: 'loan_id', type: 'uuid', nullable: true })
  loanId!: string | null

  @Column({ name: 'debit', type: 'numeric', precision: 18, scale: 2 })
  debit!: string

  @Column({ name: 'credit', type: 'numeric', precision: 18, scale: 2 })
  credit!: string

  @Column({ name: 'line_note', type: 'text', nullable: true })
  lineNote!: string | null

  @ManyToOne(() => LedgerAccount)
  @JoinColumn({ name: 'account_id' })
  account!: LedgerAccount

  @ManyToOne(() => JournalEntry)
  @JoinColumn({ name: 'journal_entry_id' })
  journalEntry!: JournalEntry

  @ManyToOne(() => Loan, { nullable: true })
  @JoinColumn({ name: 'loan_id' })
  loan!: Loan | null

  @ManyToOne(() => Member, { nullable: true })
  @JoinColumn({ name: 'member_id' })
  member!: Member | null

}
