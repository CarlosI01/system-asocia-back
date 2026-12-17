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
import { Member } from '../core/Member'

@Entity({ schema: 'documents', name: 'files' })
export class File {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'owner_member_id', type: 'uuid', nullable: true })
  ownerMemberId!: string | null

  @Column({ name: 'uploaded_by', type: 'uuid' })
  uploadedBy!: string

  @Column({ name: 'object_key', type: 'varchar', length: 500 })
  objectKey!: string

  @Column({ name: 'original_filename', type: 'varchar', length: 255 })
  originalFilename!: string

  @Column({ name: 'content_type', type: 'varchar', length: 120 })
  contentType!: string

  @Column({ name: 'byte_size', type: 'bigint' })
  byteSize!: string

  @Column({ name: 'sha256', type: 'char', length: 64 })
  sha256!: string

  @Column({ name: 'classification', type: 'varchar', length: 24 })
  classification!: string

  @Column({ name: 'malware_scan_status', type: 'varchar', length: 24 })
  malwareScanStatus!: string

  @Column({ name: 'encryption_key_ref', type: 'varchar', length: 200, nullable: true })
  encryptionKeyRef!: string | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @Column({ name: 'retention_until', type: 'date', nullable: true })
  retentionUntil!: string | null

  @Column({ name: 'deleted_at', type: 'timestamptz', nullable: true })
  deletedAt!: Date | null

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => Member, { nullable: true })
  @JoinColumn({ name: 'owner_member_id' })
  ownerMember!: Member | null

  @ManyToOne(() => User)
  @JoinColumn({ name: 'uploaded_by' })
  uploadedUser!: User

}
