import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { File } from '../documents/File'
import { BenefitClaim } from '../insurance/BenefitClaim'

@Entity({ schema: 'insurance', name: 'claim_documents' })
export class ClaimDocument {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'claim_id', type: 'uuid' })
  claimId!: string

  @Column({ name: 'file_id', type: 'uuid' })
  fileId!: string

  @Column({ name: 'document_type', type: 'varchar', length: 60 })
  documentType!: string

  @Column({ name: 'review_status', type: 'varchar', length: 25 })
  reviewStatus!: string

  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy!: string | null

  @ManyToOne(() => BenefitClaim)
  @JoinColumn({ name: 'claim_id' })
  claim!: BenefitClaim

  @ManyToOne(() => File)
  @JoinColumn({ name: 'file_id' })
  file!: File

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'reviewed_by' })
  reviewedUser!: User | null

}
