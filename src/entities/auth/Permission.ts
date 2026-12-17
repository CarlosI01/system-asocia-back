import {
  Column,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm'

@Entity({ schema: 'auth', name: 'permissions' })
export class Permission {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'code', type: 'varchar', length: 100 })
  code!: string

  @Column({ name: 'description', type: 'text', nullable: true })
  description!: string | null

}
