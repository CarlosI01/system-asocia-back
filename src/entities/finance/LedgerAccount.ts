import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Fund } from '../finance/Fund'

@Entity({ schema: 'finance', name: 'ledger_accounts' })
export class LedgerAccount {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'fund_id', type: 'uuid' })
  fundId!: string

  @Column({ name: 'parent_account_id', type: 'uuid', nullable: true })
  parentAccountId!: string | null

  @Column({ name: 'code', type: 'varchar', length: 40 })
  code!: string

  @Column({ name: 'name', type: 'varchar', length: 150 })
  name!: string

  @Column({ name: 'account_class', type: 'varchar', length: 20 })
  accountClass!: string

  @Column({ name: 'normal_side', type: 'varchar', length: 6 })
  normalSide!: string

  @Column({ name: 'active', type: 'boolean' })
  active!: boolean

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Fund)
  @JoinColumn({ name: 'fund_id' })
  fund!: Fund

  @ManyToOne(() => LedgerAccount, { nullable: true })
  @JoinColumn({ name: 'parent_account_id' })
  parentAccount!: LedgerAccount | null

}
