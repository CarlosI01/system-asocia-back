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
import { JournalEntry } from '../finance/JournalEntry'

/**
 * Lote de distribución de rendimientos del Fondo Voluntario para Crédito.
 * Se registra una sola distribución por asociación y período.
 */
@Entity({ schema: 'finance', name: 'profit_distribution_batches' })
export class ProfitDistributionBatch {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'batch_number', type: 'varchar', length: 30 })
  batchNumber!: string

  @Column({ name: 'period_key', type: 'char', length: 7 })
  periodKey!: string

  @Column({ name: 'period_start', type: 'date' })
  periodStart!: string

  @Column({ name: 'period_end', type: 'date' })
  periodEnd!: string

  @Column({ name: 'days_in_period', type: 'smallint' })
  daysInPeriod!: number

  @Column({ name: 'total_amount', type: 'numeric', precision: 18, scale: 2 })
  totalAmount!: string

  @Column({ name: 'distributed_amount', type: 'numeric', precision: 18, scale: 2, default: 0 })
  distributedAmount!: string

  @Column({ name: 'total_weight', type: 'numeric', precision: 24, scale: 4, default: 0 })
  totalWeight!: string

  @Column({ name: 'status', type: 'varchar', length: 20, default: 'posted' })
  status!: string

  @Column({ name: 'notes', type: 'text', nullable: true })
  notes!: string | null

  @Column({ name: 'journal_entry_id', type: 'uuid', nullable: true })
  journalEntryId!: string | null

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null

  @Column({ name: 'posted_by', type: 'uuid', nullable: true })
  postedBy!: string | null

  @Column({ name: 'idempotency_key_hmac', type: 'char', length: 64, nullable: true })
  idempotencyKeyHmac!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @Column({ name: 'posted_at', type: 'timestamptz', nullable: true })
  postedAt!: Date | null

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => JournalEntry, { nullable: true })
  @JoinColumn({ name: 'journal_entry_id' })
  journalEntry!: JournalEntry | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'created_by' })
  createdUser!: User | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'posted_by' })
  postedUser!: User | null
}
