import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm'
import { Permission } from '../auth/Permission'
import { Role } from '../auth/Role'

@Entity({ schema: 'auth', name: 'role_permissions' })
export class RolePermission {
  @PrimaryColumn({ name: 'role_id', type: 'uuid' })
  roleId!: string

  @PrimaryColumn({ name: 'permission_id', type: 'uuid' })
  permissionId!: string

  @Column({ name: 'assigned_at', type: 'timestamptz' })
  assignedAt!: Date

  @ManyToOne(() => Permission)
  @JoinColumn({ name: 'permission_id' })
  permission!: Permission

  @ManyToOne(() => Role)
  @JoinColumn({ name: 'role_id' })
  role!: Role

}
