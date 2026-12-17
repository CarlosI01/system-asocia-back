import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Association } from '../core/Association'

@Entity({ schema: 'governance', name: 'board_terms' })
export class BoardTerm {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'title', type: 'varchar', length: 140 })
  title!: string

  @Column({ name: 'start_on', type: 'date' })
  startOn!: string

  @Column({ name: 'end_on', type: 'date', nullable: true })
  endOn!: string | null

  @Column({ name: 'status', type: 'varchar', length: 25 })
  status!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

}
