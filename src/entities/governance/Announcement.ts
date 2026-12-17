import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Association } from '../core/Association'

@Entity({ schema: 'governance', name: 'announcements' })
export class Announcement {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'author_id', type: 'uuid' })
  authorId!: string

  @Column({ name: 'title', type: 'varchar', length: 200 })
  title!: string

  @Column({ name: 'body', type: 'text' })
  body!: string

  @Column({ name: 'audience', type: 'varchar', length: 30 })
  audience!: string

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status!: string

  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt!: Date | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => User)
  @JoinColumn({ name: 'author_id' })
  author!: User

}
