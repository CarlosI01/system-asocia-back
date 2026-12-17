import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Fund } from '../finance/Fund'

@Entity({ schema: 'finance', name: 'period_closings' })
export class PeriodClosing {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'fund_id', type: 'uuid' })
  fundId!: string

  @Column({ name: 'period_key', type: 'char', length: 7 })
  periodKey!: string

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status!: string

  @Column({ name: 'opening_balance', type: 'numeric', precision: 18, scale: 2, nullable: true })
  openingBalance!: string | null

  @Column({ name: 'closing_balance', type: 'numeric', precision: 18, scale: 2, nullable: true })
  closingBalance!: string | null

  @Column({ name: 'closed_by', type: 'uuid', nullable: true })
  closedBy!: string | null

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null

  @Column({ name: 'reopen_reason', type: 'text', nullable: true })
  reopenReason!: string | null

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'closed_by' })
  closedUser!: User | null

  @ManyToOne(() => Fund)
  @JoinColumn({ name: 'fund_id' })
  fund!: Fund

}
