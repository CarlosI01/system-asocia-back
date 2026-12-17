import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { Member } from '../core/Member'
import { File } from '../documents/File'

@Entity({ schema: 'core', name: 'member_documents' })
export class MemberDocument {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'file_id', type: 'uuid' })
  fileId!: string

  @Column({ name: 'document_type', type: 'varchar', length: 40 })
  documentType!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @ManyToOne(() => File)
  @JoinColumn({ name: 'file_id' })
  file!: File

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

}
