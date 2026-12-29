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
import { Member } from '../core/Member'
import type { CreditAuthorities } from '../core/SystemConfiguration'
import { CreditPolicyVersion } from '../credit/CreditPolicyVersion'
import { CreditApplicationStatus } from '../enums'

export type CreditCommitteeVoteValue = 'A favor' | 'En contra' | 'Ausente'

export type CreditCommitteeVoteRecord = {
  nombre: string
  cedula: string
  cargo: string
  voto: CreditCommitteeVoteValue
}

export const CREDIT_COMMITTEE_VOTE_VALUES: readonly CreditCommitteeVoteValue[] = [
  'A favor',
  'En contra',
  'Ausente',
]

export function normalizeCommitteeVotes(value: unknown): CreditCommitteeVoteRecord[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => {
      const text = (key: string) => (typeof item[key] === 'string' ? String(item[key]).trim() : '')
      const rawVote = text('voto')
      const voto = (CREDIT_COMMITTEE_VOTE_VALUES as readonly string[]).includes(rawVote)
        ? (rawVote as CreditCommitteeVoteValue)
        : 'Ausente'
      return {
        nombre: text('nombre'),
        cedula: text('cedula'),
        cargo: text('cargo'),
        voto,
      }
    })
    .filter((item) => item.nombre.length > 0)
}

@Entity({ schema: 'credit', name: 'loan_applications' })
export class LoanApplication {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'application_code', type: 'varchar', length: 32 })
  applicationCode!: string

  @Column({ name: 'member_id', type: 'uuid' })
  memberId!: string

  @Column({ name: 'policy_version_id', type: 'uuid' })
  policyVersionId!: string

  @Column({ name: 'amount_requested', type: 'numeric', precision: 18, scale: 2 })
  amountRequested!: string

  @Column({ name: 'term_months', type: 'int' })
  termMonths!: number

  @Column({ name: 'purpose', type: 'text' })
  purpose!: string

  @Column({ name: 'income_monthly', type: 'numeric', precision: 18, scale: 2, nullable: true })
  incomeMonthly!: string | null

  @Column({ name: 'expenses_monthly', type: 'numeric', precision: 18, scale: 2, nullable: true })
  expensesMonthly!: string | null

  @Column({ name: 'debts_monthly', type: 'numeric', precision: 18, scale: 2, nullable: true })
  debtsMonthly!: string | null

  @Column({ name: 'status', type: 'enum', enum: CreditApplicationStatus, enumName: 'credit.application_status' })
  status!: CreditApplicationStatus

  @Column({ name: 'modalidad_pago', type: 'varchar', length: 30, default: 'CAPITAL_MAS_INTERES' })
  modalidadPago!: string

  @Column({ name: 'recommended_amount', type: 'numeric', precision: 18, scale: 2, nullable: true })
  recommendedAmount!: string | null

  @Column({ name: 'eligible_maximum_snapshot', type: 'numeric', precision: 18, scale: 2, nullable: true })
  eligibleMaximumSnapshot!: string | null

  @Column({ name: 'public_observations', type: 'text', nullable: true })
  publicObservations!: string | null

  @Column({ name: 'private_observations', type: 'text', nullable: true })
  privateObservations!: string | null

  /** Datos congelados de la sesión de Comité que aprobó el crédito. */
  @Column({ name: 'acta_numero', type: 'varchar', length: 60, nullable: true })
  actaNumero!: string | null

  @Column({ name: 'acta_ciudad', type: 'varchar', length: 120, nullable: true })
  actaCiudad!: string | null

  @Column({ name: 'acta_fecha_reunion', type: 'date', nullable: true })
  actaFechaReunion!: string | null

  @Column({ name: 'acta_hora_inicio', type: 'varchar', length: 20, nullable: true })
  actaHoraInicio!: string | null

  @Column({ name: 'acta_hora_fin', type: 'varchar', length: 20, nullable: true })
  actaHoraFin!: string | null

  @Column({
    name: 'credito_gastos_administrativos',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  creditoGastosAdministrativos!: string | null

  @Column({
    name: 'credito_desgravamen',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  creditoDesgravamen!: string | null

  @Column({ name: 'descripcion_prenda', type: 'text', nullable: true })
  descripcionPrenda!: string | null

  @Column({ name: 'credito_autoridades', type: 'jsonb', nullable: true })
  creditoAutoridades!: CreditAuthorities | null

  /** Asistencia y votación de los integrantes del Comité en la sesión. */
  @Column({ name: 'votacion_comite', type: 'jsonb', nullable: true })
  votacionComite!: CreditCommitteeVoteRecord[] | null

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt!: Date | null

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @VersionColumn({ name: 'version' })
  version!: number

  @ManyToOne(() => Member)
  @JoinColumn({ name: 'member_id' })
  member!: Member

  @ManyToOne(() => CreditPolicyVersion)
  @JoinColumn({ name: 'policy_version_id' })
  policyVersion!: CreditPolicyVersion

}
