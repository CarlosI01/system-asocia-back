import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { File } from '../documents/File'

@Entity({ schema: 'documents', name: 'file_access_grants' })
export class FileAccessGrant {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'file_id', type: 'uuid' })
  fileId!: string

  @Column({ name: 'grantee_user_id', type: 'uuid' })
  granteeUserId!: string

  @Column({ name: 'granted_by', type: 'uuid' })
  grantedBy!: string

  @Column({ name: 'valid_until', type: 'timestamptz', nullable: true })
  validUntil!: Date | null

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null

  @ManyToOne(() => File)
  @JoinColumn({ name: 'file_id' })
  file!: File

  @ManyToOne(() => User)
  @JoinColumn({ name: 'granted_by' })
  grantedUser!: User

  @ManyToOne(() => User)
  @JoinColumn({ name: 'grantee_user_id' })
  granteeUser!: User

}
