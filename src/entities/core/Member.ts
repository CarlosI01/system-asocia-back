import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm'
import { Association } from '../core/Association'
import { Person } from '../core/Person'
import { CoreMemberStatus } from '../enums'

@Entity({ schema: 'core', name: 'members' })
export class Member {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'person_id', type: 'uuid' })
  personId!: string

  @Column({ name: 'member_code', type: 'varchar', length: 24 })
  memberCode!: string

  @Column({ name: 'joined_on', type: 'date' })
  joinedOn!: string

  @Column({ name: 'status', type: 'enum', enum: CoreMemberStatus, enumName: 'core.member_status' })
  status!: CoreMemberStatus

  @Column({ name: 'status_since', type: 'timestamptz' })
  statusSince!: Date

  @Column({ name: 'ended_on', type: 'date', nullable: true })
  endedOn!: string | null

  @Column({ name: 'recomendado_por_id', type: 'uuid', nullable: true })
  recommendedByMemberId!: string | null

  @Column({ name: 'cedula_pdf_path', type: 'varchar', length: 500, nullable: true })
  cedulaPdfPath!: string | null

  @Column({ name: 'cedula_pdf_name', type: 'varchar', length: 255, nullable: true })
  cedulaPdfName!: string | null

  @Column({ name: 'cedula_pdf_size', type: 'bigint', nullable: true })
  cedulaPdfSize!: string | null

  @Column({ name: 'cedula_pdf_uploaded_at', type: 'timestamptz', nullable: true })
  cedulaPdfUploadedAt!: Date | null

  @Column({ name: 'is_socio_15_septiembre', type: 'boolean', nullable: true })
  isSocio15Septiembre!: boolean | null

  @Column({ name: 'represented_by_member_id', type: 'uuid', nullable: true })
  representedByMemberId!: string | null

  @Column({ name: 'authorization_accepted', type: 'boolean', default: false })
  authorizationAccepted!: boolean

  @Column({ name: 'terms_accepted', type: 'boolean', default: false })
  termsAccepted!: boolean

  @Column({ name: 'authorization_accepted_at', type: 'timestamptz', nullable: true })
  authorizationAcceptedAt!: Date | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @VersionColumn({ name: 'version' })
  version!: number

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => Person)
  @JoinColumn({ name: 'person_id' })
  person!: Person

  @ManyToOne(() => Member, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'recomendado_por_id' })
  recommendedBy!: Member | null

  @ManyToOne(() => Member, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'represented_by_member_id' })
  representedBy!: Member | null

}
