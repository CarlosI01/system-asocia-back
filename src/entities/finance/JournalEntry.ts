import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Fund } from '../finance/Fund'
import { FinanceJournalStatus } from '../enums'

@Entity({ schema: 'finance', name: 'journal_entries' })
export class JournalEntry {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'fund_id', type: 'uuid' })
  fundId!: string

  @Column({ name: 'entry_number', type: 'varchar', length: 35 })
  entryNumber!: string

  @Column({ name: 'booked_on', type: 'date' })
  bookedOn!: string

  @Column({ name: 'description', type: 'text' })
  description!: string

  @Column({ name: 'source_type', type: 'varchar', length: 40 })
  sourceType!: string

  @Column({ name: 'source_id', type: 'uuid', nullable: true })
  sourceId!: string | null

  @Column({ name: 'status', type: 'enum', enum: FinanceJournalStatus, enumName: 'finance.journal_status' })
  status!: FinanceJournalStatus

  @Column({ name: 'reversal_of_id', type: 'uuid', nullable: true })
  reversalOfId!: string | null

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string

  @Column({ name: 'posted_by', type: 'uuid', nullable: true })
  postedBy!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @Column({ name: 'posted_at', type: 'timestamptz', nullable: true })
  postedAt!: Date | null

  @ManyToOne(() => User)
  @JoinColumn({ name: 'created_by' })
  createdUser!: User

  @ManyToOne(() => Fund)
  @JoinColumn({ name: 'fund_id' })
  fund!: Fund

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'posted_by' })
  postedUser!: User | null

  @ManyToOne(() => JournalEntry, { nullable: true })
  @JoinColumn({ name: 'reversal_of_id' })
  reversalOf!: JournalEntry | null

}
