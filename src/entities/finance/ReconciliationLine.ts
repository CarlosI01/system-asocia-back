import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { JournalLine } from '../finance/JournalLine'
import { Reconciliation } from '../finance/Reconciliation'

@Entity({ schema: 'finance', name: 'reconciliation_lines' })
export class ReconciliationLine {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'reconciliation_id', type: 'uuid' })
  reconciliationId!: string

  @Column({ name: 'journal_line_id', type: 'uuid' })
  journalLineId!: string

  @Column({ name: 'matched_amount', type: 'numeric', precision: 18, scale: 2 })
  matchedAmount!: string

  @Column({ name: 'matched_at', type: 'timestamptz' })
  matchedAt!: Date

  @ManyToOne(() => JournalLine)
  @JoinColumn({ name: 'journal_line_id' })
  journalLine!: JournalLine

  @ManyToOne(() => Reconciliation)
  @JoinColumn({ name: 'reconciliation_id' })
  reconciliation!: Reconciliation

}
