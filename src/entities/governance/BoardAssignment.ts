import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { BoardTerm } from '../governance/BoardTerm'

@Entity({ schema: 'governance', name: 'board_assignments' })
export class BoardAssignment {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'term_id', type: 'uuid' })
  termId!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'position', type: 'varchar', length: 80 })
  position!: string

  @Column({ name: 'start_on', type: 'date' })
  startOn!: string

  @Column({ name: 'end_on', type: 'date', nullable: true })
  endOn!: string | null

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => BoardTerm)
  @JoinColumn({ name: 'term_id' })
  term!: BoardTerm

}
