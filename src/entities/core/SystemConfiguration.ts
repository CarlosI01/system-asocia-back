import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm'
import { Association } from './Association'

export type CommitteeMember = {
  nombre: string
  cedula: string
  cargo: string
  activo?: boolean
  orden?: number
}

/** Autoridades del crédito usadas en Resolución, Pagaré y Acta del Comité. */
export type CreditAuthorities = {
  presidentaNombre: string
  presidentaCedula: string
  secretariaNombre: string
  secretariaCedula: string
  vocalNombre: string
  vocalCedula: string
  gerenteNombre: string
  gerenteCedula: string
}

export function emptyCreditAuthorities(): CreditAuthorities {
  return {
    presidentaNombre: '',
    presidentaCedula: '',
    secretariaNombre: '',
    secretariaCedula: '',
    vocalNombre: '',
    vocalCedula: '',
    gerenteNombre: '',
    gerenteCedula: '',
  }
}

export function normalizeCreditAuthorities(value: unknown): CreditAuthorities {
  const source =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  const text = (key: keyof CreditAuthorities) =>
    typeof source[key] === 'string' ? String(source[key]).trim() : ''
  return {
    presidentaNombre: text('presidentaNombre'),
    presidentaCedula: text('presidentaCedula'),
    secretariaNombre: text('secretariaNombre'),
    secretariaCedula: text('secretariaCedula'),
    vocalNombre: text('vocalNombre'),
    vocalCedula: text('vocalCedula'),
    gerenteNombre: text('gerenteNombre'),
    gerenteCedula: text('gerenteCedula'),
  }
}

/**
 * Configuración operativa de la asociación.
 *
 * `monto_aportacion_mensual` es la cuota fija que se precarga en el formulario
 * de aportaciones. `permite_excepcion_monto` habilita que tesorería registre un
 * monto distinto; `mes_cierre_anual` define el único mes habilitado para
 * retiros de ahorro (por defecto diciembre).
 */
@Entity({ schema: 'core', name: 'configuration' })
@Index('uq_core_configuration_association', ['associationId'], { unique: true })
export class SystemConfiguration {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Column({ name: 'association_id', type: 'uuid' })
  associationId!: string

  @Column({ name: 'monto_aportacion_mensual', type: 'numeric', precision: 18, scale: 2 })
  montoAportacionMensual!: string

  @Column({ name: 'permite_excepcion_monto', type: 'boolean' })
  permiteExcepcionMonto!: boolean

  @Column({ name: 'mes_cierre_anual', type: 'smallint' })
  mesCierreAnual!: number

  @Column({
    name: 'monto_minimo_fondo_voluntario',
    type: 'numeric',
    precision: 18,
    scale: 2,
    default: 0,
  })
  montoMinimoFondoVoluntario!: string

  @Column({
    name: 'monto_gasto_administrativo',
    type: 'numeric',
    precision: 18,
    scale: 2,
    default: 1,
  })
  montoGastoAdministrativo!: string

  @Column({
    name: 'monto_gasto_administrativo_ahorro_mensual',
    type: 'numeric',
    precision: 18,
    scale: 2,
    default: 1,
  })
  montoGastoAdministrativoAhorroMensual!: string

  @Column({
    name: 'plazo_minimo_retiro_ahorro_dias',
    type: 'int',
    default: 365,
  })
  plazoMinimoRetiroAhorroDias!: number

  @Column({
    name: 'monto_multa_inasistencia_reunion',
    type: 'numeric',
    precision: 18,
    scale: 2,
    default: 5,
  })
  montoMultaInasistenciaReunion!: string

  @Column({
    name: 'periodo_vigencia_tasas_anio',
    type: 'int',
  })
  periodoVigenciaTasasAnio!: number

  @Column({
    name: 'tasa_interes_credito_mensual',
    type: 'numeric',
    precision: 12,
    scale: 6,
    default: 2,
  })
  tasaInteresCreditoMensual!: string

  @Column({
    name: 'aportacion_inicial_monto',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 20,
  })
  montoAportacionInicial!: string

  @Column({
    name: 'planilla_luz_obligatoria',
    type: 'boolean',
    default: false,
  })
  planillaLuzObligatoria!: boolean

  @Column({
    name: 'texto_autorizacion_caja',
    type: 'text',
    default:
      'Autorizo a la Caja de Ahorro de la Asociación 15 de Septiembre a solicitar, verificar, conservar y tratar mi información personal y financiera para la gestión de mi membresía, ahorros, créditos y demás servicios institucionales.',
  })
  textoAutorizacionCaja!: string

  @Column({
    name: 'texto_terminos_condiciones',
    type: 'text',
    default: 'He leído y acepto los términos y condiciones de la Caja de Ahorro.',
  })
  textoTerminosCondiciones!: string

  @Column({
    name: 'comite_integrantes',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  comiteIntegrantes!: CommitteeMember[]

  @Column({
    name: 'credito_gastos_administrativos',
    type: 'numeric',
    precision: 18,
    scale: 2,
    default: 0,
  })
  creditoGastosAdministrativos!: string

  @Column({
    name: 'credito_desgravamen',
    type: 'numeric',
    precision: 18,
    scale: 2,
    default: 0,
  })
  creditoDesgravamen!: string

  @Column({
    name: 'credito_autoridades',
    type: 'jsonb',
    default: () => "'{}'::jsonb",
  })
  creditoAutoridades!: CreditAuthorities

  @Column({
    name: 'ciudad_credito',
    type: 'varchar',
    length: 120,
    default: 'Vinces',
  })
  ciudadCredito!: string

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date

  @ManyToOne(() => Association)
  @JoinColumn({ name: 'association_id' })
  association!: Association
}
