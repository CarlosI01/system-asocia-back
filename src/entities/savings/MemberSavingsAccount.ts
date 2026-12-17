import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { ContributionPlan } from '../savings/ContributionPlan'

/**
 * Cuenta de fondos del socio. El tipo separa explícitamente:
 * - `contribution_certificate`: cuota obligatoria / capital social.
 * - `ordinary_savings`: ahorro ordinario retirable en el cierre anual.
 * - `voluntary_credit_fund`: capitalización voluntaria para crédito.
 */
@Entity({ schema: 'savings', name: 'member_savings_accounts' })
export class MemberSavingsAccount {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'plan_id', type: 'uuid', nullable: true })
  planId!: string | null

  @Column({
    name: 'account_type',
    type: 'varchar',
    length: 32,
    default: 'ordinary_savings',
  })
  accountType!: string

  @Column({ name: 'opened_on', type: 'date' })
  openedOn!: string

  @Column({ name: 'closed_on', type: 'date', nullable: true })
  closedOn!: string | null

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status!: string

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => ContributionPlan, { nullable: true })
  @JoinColumn({ name: 'plan_id' })
  plan!: ContributionPlan | null

}
