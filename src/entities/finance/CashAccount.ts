import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Fund } from '../finance/Fund'
import { LedgerAccount } from '../finance/LedgerAccount'

@Entity({ schema: 'finance', name: 'cash_accounts' })
export class CashAccount {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'fund_id', type: 'uuid' })
  fundId!: string

  @Column({ name: 'ledger_account_id', type: 'uuid' })
  ledgerAccountId!: string

  @Column({ name: 'name', type: 'varchar', length: 120 })
  name!: string

  @Column({ name: 'cash_account_kind', type: 'varchar', length: 20 })
  cashAccountKind!: string

  @Column({ name: 'external_reference_masked', type: 'varchar', length: 70, nullable: true })
  externalReferenceMasked!: string | null

  @Column({ name: 'active', type: 'boolean' })
  active!: boolean

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Fund)
  @JoinColumn({ name: 'fund_id' })
  fund!: Fund

  @ManyToOne(() => LedgerAccount)
  @JoinColumn({ name: 'ledger_account_id' })
  ledgerAccount!: LedgerAccount

}
