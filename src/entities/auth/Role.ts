import {
  Column,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm'

@Entity({ schema: 'auth', name: 'roles' })
export class Role {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'code', type: 'varchar', length: 60 })
  code!: string

  @Column({ name: 'display_name', type: 'varchar', length: 100 })
  displayName!: string

  @Column({ name: 'description', type: 'text', nullable: true })
  description!: string | null

  @Column({ name: 'is_system', type: 'boolean' })
  isSystem!: boolean

}
