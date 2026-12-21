import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm'
import { User } from '../auth/User'
import { Association } from '../core/Association'
import { Member } from '../core/Member'
import { GovernanceMeetingStatus } from '../enums'

@Entity({ schema: 'governance', name: 'meetings' })
export class Meeting {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'organizer_member_id', type: 'uuid', nullable: true })
  organizerMemberId!: string | null

  @Column({ name: 'title', type: 'varchar', length: 180 })
  title!: string

  @Column({ name: 'meeting_type', type: 'varchar', length: 35 })
  meetingType!: string

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt!: Date

  @Column({ name: 'ends_at', type: 'timestamptz', nullable: true })
  endsAt!: Date | null

  @Column({ name: 'mode', type: 'varchar', length: 20 })
  mode!: string

  @Column({ name: 'location', type: 'varchar', length: 250, nullable: true })
  location!: string | null

  @Column({ name: 'description', type: 'text', nullable: true })
  description!: string | null

  @Column({ name: 'agenda', type: 'jsonb' })
  agenda!: unknown

  /** Datos oficiales de la convocatoria (plantilla imprimible de Secretaría). */
  @Column({ name: 'nature', type: 'varchar', length: 80, nullable: true })
  nature!: string | null

  @Column({ name: 'address', type: 'varchar', length: 300, nullable: true })
  address!: string | null

  @Column({ name: 'reference', type: 'varchar', length: 300, nullable: true })
  reference!: string | null

  @Column({ name: 'agenda_items', type: 'jsonb', nullable: true })
  agendaItems!: unknown

  @Column({ name: 'attendance_note', type: 'text', nullable: true })
  attendanceNote!: string | null

  @Column({ name: 'issued_city', type: 'varchar', length: 120, nullable: true })
  issuedCity!: string | null

  @Column({ name: 'issued_date', type: 'date', nullable: true })
  issuedDate!: string | null

  @Column({ name: 'signer_name', type: 'varchar', length: 180, nullable: true })
  signerName!: string | null

  @Column({ name: 'signer_role', type: 'varchar', length: 120, nullable: true })
  signerRole!: string | null

  @Column({ name: 'has_second_signer', type: 'boolean', default: false })
  hasSecondSigner!: boolean

  @Column({ name: 'second_signer_name', type: 'varchar', length: 180, nullable: true })
  secondSignerName!: string | null

  @Column({ name: 'second_signer_role', type: 'varchar', length: 120, nullable: true })
  secondSignerRole!: string | null

  @Column({ name: 'confirmation_deadline', type: 'timestamptz', nullable: true })
  confirmationDeadline!: Date | null

  @Column({ name: 'fine_amount', type: 'numeric', precision: 18, scale: 2, nullable: true })
  fineAmount!: string | null

  @Column({ name: 'status', type: 'enum', enum: GovernanceMeetingStatus, enumName: 'governance.meeting_status' })
  status!: GovernanceMeetingStatus

  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt!: Date | null

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association

  @ManyToOne(() => User)
  @JoinColumn({ name: 'created_by' })
  createdUser!: User

  @ManyToOne(() => Member, { nullable: true })
  @JoinColumn({ name: 'organizer_member_id' })
  organizerMember!: Member | null

}
