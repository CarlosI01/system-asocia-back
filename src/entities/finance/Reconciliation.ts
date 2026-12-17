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

@Entity({ schema: 'finance', name: 'reconciliations' })
export class Reconciliation {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'cash_account_id', type: 'uuid' })
  cashAccountId!: string

  @Column({ name: 'period_from', type: 'date' })
  periodFrom!: string

  @Column({ name: 'period_to', type: 'date' })
  periodTo!: string

  @Column({ name: 'statement_ending_balance', type: 'numeric', precision: 18, scale: 2 })
  statementEndingBalance!: string

  @Column({ name: 'ledger_ending_balance', type: 'numeric', precision: 18, scale: 2 })
  ledgerEndingBalance!: string

  @Column({ name: 'status', type: 'varchar', length: 24 })
  status!: string

  @Column({ name: 'reconciled_by', type: 'uuid', nullable: true })
  reconciledBy!: string | null

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'approved_by' })
  approvedUser!: User | null

  @ManyToOne(() => CashAccount)
  @JoinColumn({ name: 'cash_account_id' })
  cashAccount!: CashAccount

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'reconciled_by' })
  reconciledUser!: User | null

}
