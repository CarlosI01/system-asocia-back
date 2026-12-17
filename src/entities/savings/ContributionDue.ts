import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  VersionColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { ContributionPlan } from '../savings/ContributionPlan'
import { MemberSavingsAccount } from '../savings/MemberSavingsAccount'
import { SavingsDueStatus } from '../enums'

@Entity({ schema: 'savings', name: 'contribution_dues' })
export class ContributionDue {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'savings_account_id', type: 'uuid' })
  savingsAccountId!: string

  @Column({ name: 'plan_id', type: 'uuid' })
  planId!: string

  @Column({ name: 'period_key', type: 'char', length: 7 })
  periodKey!: string

  @Column({ name: 'due_on', type: 'date' })
  dueOn!: string

  @Column({ name: 'expected_amount', type: 'numeric', precision: 18, scale: 2 })
  expectedAmount!: string

  @Column({ name: 'paid_amount', type: 'numeric', precision: 18, scale: 2 })
  paidAmount!: string

  @Column({ name: 'status', type: 'enum', enum: SavingsDueStatus, enumName: 'savings.due_status' })
  status!: SavingsDueStatus

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @VersionColumn({ name: 'version' })
  version!: number

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => ContributionPlan)
  @JoinColumn({ name: 'plan_id' })
  plan!: ContributionPlan

  @ManyToOne(() => MemberSavingsAccount)
  @JoinColumn({ name: 'savings_account_id' })
  savingsAccount!: MemberSavingsAccount

}
