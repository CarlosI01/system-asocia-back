import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Loan } from '../credit/Loan'
import { CreditInstallmentStatus } from '../enums'

@Entity({ schema: 'credit', name: 'loan_installments' })
export class LoanInstallment {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'loan_id', type: 'uuid' })
  loanId!: string

  @Column({ name: 'schedule_version', type: 'int' })
  scheduleVersion!: number

  @Column({ name: 'installment_no', type: 'int' })
  installmentNo!: number

  @Column({ name: 'due_on', type: 'date' })
  dueOn!: string

  @Column({ name: 'opening_principal', type: 'numeric', precision: 18, scale: 2 })
  openingPrincipal!: string

  @Column({ name: 'planned_principal', type: 'numeric', precision: 18, scale: 2 })
  plannedPrincipal!: string

  @Column({ name: 'planned_interest', type: 'numeric', precision: 18, scale: 2 })
  plannedInterest!: string

  @Column({ name: 'planned_payment', type: 'numeric', precision: 18, scale: 2 })
  plannedPayment!: string

  @Column({ name: 'paid_principal', type: 'numeric', precision: 18, scale: 2 })
  paidPrincipal!: string

  @Column({ name: 'paid_interest', type: 'numeric', precision: 18, scale: 2 })
  paidInterest!: string

  @Column({ name: 'status', type: 'enum', enum: CreditInstallmentStatus, enumName: 'credit.installment_status' })
  status!: CreditInstallmentStatus

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Loan)
  @JoinColumn({ name: 'loan_id' })
  loan!: Loan

}
