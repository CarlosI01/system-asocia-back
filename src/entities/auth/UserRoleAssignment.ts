import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Role } from '../auth/Role'
import { User } from '../auth/User'
import { Association } from '../core/Association'

@Entity({ schema: 'auth', name: 'user_role_assignments' })
export class UserRoleAssignment {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'role_id', type: 'uuid' })
  roleId!: string

  @Column({ name: 'granted_by', type: 'uuid', nullable: true })
  grantedBy!: string | null

  @Column({ name: 'granted_at', type: 'timestamptz' })
  grantedAt!: Date

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'granted_by' })
  grantedUser!: User | null

  @ManyToOne(() => Role)
  @JoinColumn({ name: 'role_id' })
  role!: Role

  @ManyToOne(() => User)
  @JoinColumn({ name: 'user_id' })
  user!: User

}
