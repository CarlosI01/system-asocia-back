import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Member } from '../core/Member'
import { Person } from '../core/Person'

@Entity({ schema: 'insurance', name: 'beneficiaries' })
export class Beneficiary {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'person_id', type: 'uuid' })
  personId!: string

  @Column({ name: 'relationship', type: 'varchar', length: 40, nullable: true })
  relationship!: string | null

  @Column({ name: 'allocation_percent', type: 'numeric', precision: 5, scale: 2, nullable: true })
  allocationPercent!: string | null

  @Column({ name: 'valid_from', type: 'date' })
  validFrom!: string

  @Column({ name: 'valid_to', type: 'date', nullable: true })
  validTo!: string | null

  @Column({ name: 'approved_by', type: 'uuid', nullable: true })
  approvedBy!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'approved_by' })
  approvedUser!: User | null

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => Person)
  @JoinColumn({ name: 'person_id' })
  person!: Person

}
