import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Association } from './Association'
import { Member } from './Member'

@Entity({ schema: 'core', name: 'member_liquidations' })
export class MemberLiquidation {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'settlement_number', type: 'varchar', length: 32 })
  settlementNumber!: string

  @Column({ name: 'status', type: 'varchar', length: 20, default: 'emitida' })
  status!: string

  @Column({ name: 'previous_member_status', type: 'varchar', length: 30 })
  previousMemberStatus!: string

  @Column({ name: 'effective_on', type: 'date' })
  effectiveOn!: string

  @Column({ name: 'reason', type: 'text' })
  reason!: string

  @Column({ name: 'notes', type: 'text', nullable: true })
  notes!: string | null

  @Column({ name: 'certificates_total', type: 'numeric', precision: 18, scale: 2, default: 0 })
  certificatesTotal!: string

  @Column({ name: 'annual_savings_base', type: 'numeric', precision: 18, scale: 2, default: 0 })
  annualSavingsBase!: string

  @Column({ name: 'ordinary_savings_total', type: 'numeric', precision: 18, scale: 2, default: 0 })
  ordinarySavingsTotal!: string

  @Column({ name: 'annual_savings_total', type: 'numeric', precision: 18, scale: 2, default: 0 })
  annualSavingsTotal!: string

  @Column({ name: 'rendimientos_total', type: 'numeric', precision: 18, scale: 2, default: 0 })
  rendimientosTotal!: string

  @Column({ name: 'fines_pending_total', type: 'numeric', precision: 18, scale: 2, default: 0 })
  finesPendingTotal!: string

  @Column({ name: 'fines_applied_total', type: 'numeric', precision: 18, scale: 2, default: 0 })
  finesAppliedTotal!: string

  @Column({ name: 'admin_expense', type: 'numeric', precision: 18, scale: 2, default: 0 })
  adminExpense!: string

  @Column({ name: 'admin_expense_applied', type: 'numeric', precision: 18, scale: 2, default: 0 })
  adminExpenseApplied!: string

  @Column({ name: 'total_haberes', type: 'numeric', precision: 18, scale: 2, default: 0 })
  totalHaberes!: string

  @Column({ name: 'total_deductions', type: 'numeric', precision: 18, scale: 2, default: 0 })
  totalDeductions!: string

  @Column({ name: 'net_payable', type: 'numeric', precision: 18, scale: 2, default: 0 })
  netPayable!: string

  @Column({ name: 'payment_method', type: 'varchar', length: 24, default: 'cash' })
  paymentMethod!: string

  @Column({ name: 'external_reference', type: 'varchar', length: 120, nullable: true })
  externalReference!: string | null

  @Column({ name: 'fine_ids', type: 'jsonb', default: () => "'[]'::jsonb" })
  fineIds!: string[]

  @Column({ name: 'journal_entry_ids', type: 'jsonb', default: () => "'[]'::jsonb" })
  journalEntryIds!: string[]

  @Column({ name: 'savings_journal_entry_id', type: 'uuid', nullable: true })
  savingsJournalEntryId!: string | null

  @Column({ name: 'loan_journal_entry_id', type: 'uuid', nullable: true })
  loanJournalEntryId!: string | null

  @Column({ name: 'liquidated_by', type: 'uuid', nullable: true })
  liquidatedBy!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member
}
