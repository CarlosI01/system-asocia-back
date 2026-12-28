import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm'

/**
 * Egresos del Fondo de Gastos Administrativos.
 * Cada registro se respalda con un asiento contable que debita la cuenta de
 * ingresos administrativos (SAV-INCOME) y acredita la caja del fondo.
 */
@Entity({ schema: 'finance', name: 'admin_expense_movements' })
export class AdminExpenseMovement {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'fund_id', type: 'uuid' })
  fundId!: string

  @Column({ name: 'journal_entry_id', type: 'uuid', nullable: true })
  journalEntryId!: string | null

  @Column({ name: 'expense_date', type: 'date' })
  expenseDate!: string

  @Column({ name: 'concept', type: 'text' })
  concept!: string

  @Column({ name: 'amount', type: 'numeric', precision: 18, scale: 2 })
  amount!: string

  @Column({ name: 'responsible', type: 'varchar', length: 180 })
  responsible!: string

  @Column({ name: 'note', type: 'text', nullable: true })
  note!: string | null

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date
}
