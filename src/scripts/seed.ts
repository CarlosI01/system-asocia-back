import 'reflect-metadata'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import bcrypt from 'bcryptjs'
import { AppDataSource } from '../config/database'
import { env } from '../config/env'
import { User } from '../entities'
import {
  createAccount,
  ensureDefaultAssociation,
  ensureRoleCatalog,
} from '../modules/auth/bootstrap.service'
import { configurationService } from '../modules/configuration/configuration.service'
import { addDaysIso, addMonthsIso } from '../modules/credit/credit.constants'
import { ensureFinanceCatalog } from '../modules/finance/finance.bootstrap'
import { normalizeEmail } from '../utils/crypto'

process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'warn'

/**
 * Seed operativo de la Caja de Ahorro "Innovación Agro" (Vinces, Los Ríos).
 *
 * 1. Limpia de forma segura los datos transaccionales y los usuarios ficticios
 *    de demostraciones anteriores.
 * 2. Conserva la estructura, el catálogo contable SEPS, los 10 roles y los 28
 *    permisos.
 * 3. Carga un escenario integral de 30 socios para probar de inmediato:
 *    directiva, tesorería, comité de crédito, auditoría, estados de membresía,
 *    cuentas SEPS, fondo voluntario, rendimientos, cartera al día y en mora,
 *    garantías solidarias, solicitudes, gobernanza y expediente documental.
 *
 * Usa la API real del proyecto en un servidor efímero para que comprobantes,
 * asientos, bloqueos de garantías, auditoría e idempotencia se generen con las
 * mismas reglas que usa el Panel Administrativo.
 */

type Json = any
type ApiResult = { data: Json; meta?: Json; [key: string]: Json }

class SeedApiError extends Error {
  readonly status: number
  readonly code: string
  readonly body: unknown

  constructor(status: number, code: string, message: string, body: unknown) {
    super(message)
    this.name = 'SeedApiError'
    this.status = status
    this.code = code
    this.body = body
  }
}

type SeedUser = {
  key: string
  givenNames: string
  familyNames: string
  email: string
  password: string
  role: string
  joinedOn: string
  birthDate: string
  identityNumber: string
  phone: string
  address: string
  label: string
}

const SEED_USERS: SeedUser[] = [
  {
    key: 'admin',
    givenNames: 'Carlos Alberto',
    familyNames: 'Mendoza Vera',
    email: 'admin@innovacionagro.ec',
    password: 'AdminAgro2026!',
    role: 'admin',
    joinedOn: '2024-01-15',
    birthDate: '1978-03-12',
    identityNumber: '1203456783',
    phone: '0991000001',
    address: 'Av. 9 de Octubre y Sucre, Vinces, Los Ríos',
    label: 'Presidente / Administrador General',
  },
  {
    key: 'tesorero',
    givenNames: 'María Fernanda',
    familyNames: 'Cedeño Zambrano',
    email: 'tesoreria@innovacionagro.ec',
    password: 'TesoreriaAgro2026!',
    role: 'treasurer',
    joinedOn: '2024-02-05',
    birthDate: '1986-07-24',
    identityNumber: '1204567893',
    phone: '0991000002',
    address: 'Calle Bolívar 214, Vinces, Los Ríos',
    label: 'Tesorero / Recaudador',
  },
  {
    key: 'comite',
    givenNames: 'José Antonio',
    familyNames: 'Paredes Molina',
    email: 'credito@innovacionagro.ec',
    password: 'CreditoAgro2026!',
    role: 'credit_committee',
    joinedOn: '2024-02-20',
    birthDate: '1981-11-08',
    identityNumber: '1205678905',
    phone: '0991000003',
    address: 'Recinto San Pedro, Vinces, Los Ríos',
    label: 'Comité de Crédito',
  },
  {
    key: 'auditor',
    givenNames: 'Rosa Elena',
    familyNames: 'Benítez Salazar',
    email: 'auditoria@innovacionagro.ec',
    password: 'AuditoriaAgro2026!',
    role: 'auditor_contador',
    joinedOn: '2024-03-01',
    birthDate: '1984-05-19',
    identityNumber: '1206789016',
    phone: '0991000004',
    address: 'Cdla. Los Almendros, Vinces, Los Ríos',
    label: 'Auditor Contador / Junta de Vigilancia',
  },
  {
    key: 'luis',
    givenNames: 'Luis Alberto',
    familyNames: 'Vera Cedeño',
    email: 'luis.vera@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-03-10',
    birthDate: '1989-01-17',
    identityNumber: '1207890128',
    phone: '0991000005',
    address: 'Recinto La Unión, Vinces, Los Ríos',
    label: 'Socio · productor de cacao',
  },
  {
    key: 'carmen',
    givenNames: 'Carmen María',
    familyNames: 'Zambrano Rojas',
    email: 'carmen.zambrano@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-03-18',
    birthDate: '1992-09-02',
    identityNumber: '1208901239',
    phone: '0991000006',
    address: 'Recinto Santa Lucía, Vinces, Los Ríos',
    label: 'Socia · productora de arroz',
  },
  {
    key: 'manuel',
    givenNames: 'Manuel de Jesús',
    familyNames: 'Paredes Macías',
    email: 'manuel.paredes@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-04-02',
    birthDate: '1983-12-11',
    identityNumber: '1209012341',
    phone: '0991000007',
    address: 'Recinto Cabuyal, Vinces, Los Ríos',
    label: 'Socio · productor de cacao',
  },
  {
    key: 'ana',
    givenNames: 'Ana Lucía',
    familyNames: 'Torres Mendoza',
    email: 'ana.torres@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-04-15',
    birthDate: '1994-06-28',
    identityNumber: '1210123459',
    phone: '0991000008',
    address: 'Recinto Playas de Vinces, Los Ríos',
    label: 'Socia · productora de arroz',
  },
  {
    key: 'jorge',
    givenNames: 'Jorge Washington',
    familyNames: 'Cedeño Vera',
    email: 'jorge.cedeno@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-05-06',
    birthDate: '1987-08-14',
    identityNumber: '1211234560',
    phone: '0991000009',
    address: 'Recinto Colorado, Vinces, Los Ríos',
    label: 'Socio · productor de cacao',
  },
  {
    key: 'patricia',
    givenNames: 'Patricia Elena',
    familyNames: 'Molina Ruiz',
    email: 'patricia.molina@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-05-22',
    birthDate: '1990-02-07',
    identityNumber: '1212345670',
    phone: '0991000010',
    address: 'Recinto San José, Vinces, Los Ríos',
    label: 'Socia · productora de maíz',
  },
  {
    key: 'martha',
    givenNames: 'Martha Cecilia',
    familyNames: 'Espinoza Bravo',
    email: 'martha.espinoza@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-06-10',
    birthDate: '1988-04-21',
    identityNumber: '1213456781',
    phone: '0991000011',
    address: 'Recinto San Antonio, Vinces, Los Ríos',
    label: 'Socia · productora de plátano',
  },
  {
    key: 'ramon',
    givenNames: 'Ramón Ignacio',
    familyNames: 'Salinas Murillo',
    email: 'ramon.salinas@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-06-25',
    birthDate: '1979-09-15',
    identityNumber: '1214567891',
    phone: '0991000012',
    address: 'Recinto Las Mercedes, Vinces, Los Ríos',
    label: 'Socio · productor de arroz',
  },
  {
    key: 'gladys',
    givenNames: 'Gladys Marlene',
    familyNames: 'Vélez Andrade',
    email: 'gladys.velez@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-07-08',
    birthDate: '1985-12-03',
    identityNumber: '1215678903',
    phone: '0991000013',
    address: 'Calle Sucre y Rocafuerte, Vinces, Los Ríos',
    label: 'Socia · comerciante local',
  },
  {
    key: 'wilmer',
    givenNames: 'Wilmer Stalin',
    familyNames: 'Cedeño Mera',
    email: 'wilmer.cedeno@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-07-19',
    birthDate: '1991-03-27',
    identityNumber: '1216789014',
    phone: '0991000014',
    address: 'Recinto Cabuyal, Vinces, Los Ríos',
    label: 'Socio · productor de maíz',
  },
  {
    key: 'sonia',
    givenNames: 'Sonia Elizabeth',
    familyNames: 'Vera Loor',
    email: 'sonia.vera@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-08-01',
    birthDate: '1993-08-09',
    identityNumber: '1217890126',
    phone: '0991000015',
    address: 'Recinto La Unión, Vinces, Los Ríos',
    label: 'Socia · productora de cacao',
  },
  {
    key: 'freddy',
    givenNames: 'Freddy Alberto',
    familyNames: 'Muñoz Sánchez',
    email: 'freddy.munoz@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-08-14',
    birthDate: '1982-06-14',
    identityNumber: '1218901237',
    phone: '0991000016',
    address: 'Recinto Playas de Vinces, Los Ríos',
    label: 'Socio · productor de plátano',
  },
  {
    key: 'narcisa',
    givenNames: 'Narcisa de Jesús',
    familyNames: 'Loor Cedeño',
    email: 'narcisa.loor@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-08-29',
    birthDate: '1976-11-30',
    identityNumber: '1219012349',
    phone: '0991000017',
    address: 'Calle Bolívar, Vinces, Los Ríos',
    label: 'Socia · comerciante local',
  },
  {
    key: 'bolivar',
    givenNames: 'Bolívar Enrique',
    familyNames: 'Macías Paredes',
    email: 'bolivar.macias@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-09-05',
    birthDate: '1980-01-19',
    identityNumber: '1220123457',
    phone: '0991000018',
    address: 'Recinto Santa Lucía, Vinces, Los Ríos',
    label: 'Socio · productor de arroz',
  },
  {
    key: 'johanna',
    givenNames: 'Johanna Isabel',
    familyNames: 'Rojas Vera',
    email: 'johanna.rojas@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-09-17',
    birthDate: '1995-02-11',
    identityNumber: '1221234568',
    phone: '0991000019',
    address: 'Recinto San Pedro, Vinces, Los Ríos',
    label: 'Socia · productora de maíz',
  },
  {
    key: 'kleber',
    givenNames: 'Kleber Antonio',
    familyNames: 'Sánchez Mendoza',
    email: 'kleber.sanchez@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-09-28',
    birthDate: '1987-07-07',
    identityNumber: '1222345678',
    phone: '0991000020',
    address: 'Recinto Colorado, Vinces, Los Ríos',
    label: 'Socio · productor de cacao',
  },
  {
    key: 'miriam',
    givenNames: 'Miriam del Rocío',
    familyNames: 'Cedeño Bravo',
    email: 'miriam.cedeno@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2026-10-03',
    birthDate: '1996-05-22',
    identityNumber: '1223456789',
    phone: '0991000021',
    address: 'Recinto El Triunfo, Vinces, Los Ríos',
    label: 'Socia · comerciante local',
  },
  {
    key: 'angel',
    givenNames: 'Ángel Rafael',
    familyNames: 'Vera Solís',
    email: 'angel.vera@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2026-10-15',
    birthDate: '1990-10-08',
    identityNumber: '1224567899',
    phone: '0991000022',
    address: 'Recinto San José, Vinces, Los Ríos',
    label: 'Socio · productor de plátano',
  },
  {
    key: 'veronica',
    givenNames: 'Verónica Alexandra',
    familyNames: 'Mendoza Loor',
    email: 'veronica.mendoza@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2026-11-20',
    birthDate: '1994-01-06',
    identityNumber: '1225678901',
    phone: '0991000023',
    address: 'Recinto La Esperanza, Vinces, Los Ríos',
    label: 'Prospecto · solicitud en revisión',
  },
  {
    key: 'hector',
    givenNames: 'Héctor Manuel',
    familyNames: 'Paredes Cedeño',
    email: 'hector.paredes@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2026-11-24',
    birthDate: '1984-09-13',
    identityNumber: '1226789012',
    phone: '0991000024',
    address: 'Recinto San Isidro, Vinces, Los Ríos',
    label: 'Prospecto · solicitud en revisión',
  },
  {
    key: 'rosa',
    givenNames: 'Rosa Angélica',
    familyNames: 'Macías Vera',
    email: 'rosa.macias@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2026-11-28',
    birthDate: '1998-03-30',
    identityNumber: '1227890124',
    phone: '0991000025',
    address: 'Recinto Las Palmas, Vinces, Los Ríos',
    label: 'Prospecto · solicitud en revisión',
  },
  {
    key: 'juan',
    givenNames: 'Juan Carlos',
    familyNames: 'Zambrano Solís',
    email: 'juan.zambrano@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-12-05',
    birthDate: '1981-04-18',
    identityNumber: '1228901235',
    phone: '0991000026',
    address: 'Recinto San José, Vinces, Los Ríos',
    label: 'Socio suspendido · incumplimiento',
  },
  {
    key: 'auxiliadora',
    givenNames: 'María Auxiliadora',
    familyNames: 'Solís Murillo',
    email: 'auxiliadora.solis@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2026-01-15',
    birthDate: '1979-12-12',
    identityNumber: '1229012347',
    phone: '0991000027',
    address: 'Recinto Santa Bárbara, Vinces, Los Ríos',
    label: 'Socia suspendida · incumplimiento',
  },
  {
    key: 'segundo',
    givenNames: 'Segundo Benito',
    familyNames: 'Murillo Vera',
    email: 'segundo.murillo@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2026-02-10',
    birthDate: '1973-08-24',
    identityNumber: '1230123455',
    phone: '0991000028',
    address: 'Recinto Cabuyal, Vinces, Los Ríos',
    label: 'Socio suspendido · incumplimiento',
  },
  {
    key: 'mercedes',
    givenNames: 'Mercedes del Carmen',
    familyNames: 'Loor Espinoza',
    email: 'mercedes.loor@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-10-12',
    birthDate: '1968-02-02',
    identityNumber: '1231234566',
    phone: '0991000029',
    address: 'Recinto San Antonio, Vinces, Los Ríos',
    label: 'Socia retirada · liquidación',
  },
  {
    key: 'pedro',
    givenNames: 'Pedro Pablo',
    familyNames: 'Espinoza Vera',
    email: 'pedro.espinoza@innovacionagro.ec',
    password: 'SocioAgro2026!',
    role: 'member',
    joinedOn: '2025-11-03',
    birthDate: '1971-06-16',
    identityNumber: '1232345676',
    phone: '0991000030',
    address: 'Recinto El Rosario, Vinces, Los Ríos',
    label: 'Socio retirado · liquidación',
  },
]

type SeedMemberStatus = 'pending' | 'active' | 'suspended' | 'withdrawn'

type SeedStatusScenario = {
  status: SeedMemberStatus
  reason?: string
  effectiveOn?: string
}

type SeedVoluntaryPlan = {
  amount: string
  monthsAgo: number
  reference: string
}

const MEMBER_STATUS_SCENARIOS: Record<string, SeedStatusScenario> = {
  veronica: {
    status: 'pending',
    reason: 'Solicitud de ingreso recibida; pendiente de aprobación y pago inicial del Certificado de Aportación.',
    effectiveOn: '2026-11-20',
  },
  hector: {
    status: 'pending',
    reason: 'Solicitud de ingreso recibida; documentación en revisión por la comisión de admisión.',
    effectiveOn: '2026-11-24',
  },
  rosa: {
    status: 'pending',
    reason: 'Prospecto registrado; pendiente de aprobación de ingreso y aporte inicial.',
    effectiveOn: '2026-11-28',
  },
  juan: {
    status: 'suspended',
    reason: 'Suspensión temporal por incumplimiento prolongado de aportaciones (tres períodos).',
    effectiveOn: '2026-11-15',
  },
  auxiliadora: {
    status: 'suspended',
    reason: 'Suspensión por mora mayor a 90 días y solicitud de revisión de compromiso de pago.',
    effectiveOn: '2026-11-18',
  },
  segundo: {
    status: 'suspended',
    reason: 'Cuenta suspendida por falta de aportes y actualización de datos pendiente.',
    effectiveOn: '2026-11-22',
  },
  mercedes: {
    status: 'withdrawn',
    reason: 'Retiro voluntario y liquidación de cuentas SEPS; certificados de aportación devueltos.',
    effectiveOn: '2026-11-25',
  },
  pedro: {
    status: 'withdrawn',
    reason: 'Liquidación por retiro definitivo de la asociación; cuentas de ahorro cerradas.',
    effectiveOn: '2026-11-27',
  },
}

const CERTIFICATE_HISTORY: Record<string, number[]> = {
  admin: [5, 4, 3, 2, 1, 0],
  tesorero: [5, 4, 3, 2, 1, 0],
  comite: [5, 4, 3, 2, 1, 0],
  auditor: [5, 4, 3, 2, 1, 0],
  luis: [5, 4, 3, 2, 1, 0],
  carmen: [5, 4, 3, 2, 1, 0],
  manuel: [5, 4, 3, 2, 1, 0],
  ana: [5, 4, 3, 2, 1, 0],
  jorge: [5, 4, 3, 2, 1, 0],
  patricia: [4, 3, 2, 1, 0],
  martha: [5, 4, 3, 2, 1, 0],
  ramon: [5, 4, 3, 2, 1, 0],
  gladys: [5, 4, 3, 2, 1, 0],
  wilmer: [5, 4, 3, 2, 1, 0],
  sonia: [5, 4, 3, 2, 1, 0],
  freddy: [3, 2, 1],
  narcisa: [5, 4, 3, 2, 1, 0],
  bolivar: [3, 2, 1],
  johanna: [3, 2, 1],
  kleber: [5, 4, 3, 2, 1, 0],
  miriam: [0],
  angel: [0],
  veronica: [],
  hector: [],
  rosa: [],
  juan: [4, 3, 2, 1],
  auxiliadora: [4, 3, 2, 1],
  segundo: [4, 3, 2, 1],
  mercedes: [2, 1, 0],
  pedro: [2, 1, 0],
}

const ORDINARY_HISTORY: Record<string, number[]> = {
  admin: [2, 1, 0],
  tesorero: [2, 1, 0],
  comite: [2, 1, 0],
  auditor: [2, 1, 0],
  luis: [2, 1, 0],
  carmen: [2, 1, 0],
  manuel: [2, 1, 0],
  ana: [2, 1, 0],
  jorge: [2, 1, 0],
  patricia: [1, 0],
  martha: [2, 1, 0],
  ramon: [2, 1, 0],
  gladys: [2, 1, 0],
  wilmer: [2, 1, 0],
  sonia: [2, 1, 0],
  freddy: [2, 1],
  narcisa: [2, 1, 0],
  bolivar: [2, 1],
  johanna: [2, 1],
  kleber: [2, 1, 0],
  miriam: [0],
  angel: [0],
  veronica: [],
  hector: [],
  rosa: [],
  juan: [2, 1],
  auxiliadora: [2, 1],
  segundo: [2, 1],
  mercedes: [2, 1, 0],
  pedro: [2, 1, 0],
}

const ORDINARY_AMOUNT: Record<string, string> = {
  mercedes: '40.00',
  pedro: '40.00',
}

const ORDINARY_WITHDRAWALS: Record<string, string> = {
  bolivar: '30.00',
  johanna: '20.00',
  freddy: '10.00',
  mercedes: '120.00',
  pedro: '120.00',
}

const VOLUNTARY_PLANS: Record<string, SeedVoluntaryPlan> = {
  luis: { amount: '400.00', monthsAgo: 5, reference: 'FV-LUIS-2026-07' },
  manuel: { amount: '150.00', monthsAgo: 3, reference: 'FV-MANUEL-2026-09' },
  jorge: { amount: '1200.00', monthsAgo: 3, reference: 'FV-JORGE-2026-09' },
  patricia: { amount: '800.00', monthsAgo: 2, reference: 'FV-PATRICIA-2026-10' },
  martha: { amount: '400.00', monthsAgo: 2, reference: 'FV-MARTHA-2026-10' },
  ramon: { amount: '800.00', monthsAgo: 2, reference: 'FV-RAMON-2026-10' },
  gladys: { amount: '1200.00', monthsAgo: 1, reference: 'FV-GLADYS-2026-11' },
  sonia: { amount: '150.00', monthsAgo: 1, reference: 'FV-SONIA-2026-11' },
  freddy: { amount: '50.00', monthsAgo: 1, reference: 'FV-FREDDY-2026-11' },
  narcisa: { amount: '1200.00', monthsAgo: 1, reference: 'FV-NARCISA-2026-11' },
  bolivar: { amount: '800.00', monthsAgo: 1, reference: 'FV-BOLIVAR-2026-11' },
  johanna: { amount: '400.00', monthsAgo: 1, reference: 'FV-JOHANNA-2026-11' },
  kleber: { amount: '150.00', monthsAgo: 1, reference: 'FV-KLEBER-2026-11' },
  miriam: { amount: '50.00', monthsAgo: 1, reference: 'FV-MIRIAM-2026-11' },
  angel: { amount: '50.00', monthsAgo: 1, reference: 'FV-ANGEL-2026-11' },
}

/**
 * Orden de borrado compatible con las claves foráneas. No se tocan:
 * core.associations, core.configuration, auth.roles, auth.permissions,
 * auth.role_permissions, auth.security_policies, finance.funds,
 * finance.ledger_accounts, finance.cash_accounts, governance.fine_policies
 * ni public.migrations.
 */
const CLEANUP_STATEMENTS: string[] = [
  // Auditoría generada por pruebas anteriores.
  'DELETE FROM audit.sensitive_access_log',
  'DELETE FROM audit.security_events',
  'DELETE FROM audit.outbox_events',
  'DELETE FROM audit.idempotency_requests',
  'DELETE FROM audit.audit_events',

  // Reglas administrativas nuevas (prórrogas y liquidaciones).
  'DELETE FROM credit.payment_extension_requests',
  'DELETE FROM core.member_liquidations',
  'DELETE FROM governance.attendance_records',

  // Movimientos de ahorro y asignaciones que apuntan a comprobantes y asientos.
  'DELETE FROM core.member_documents',
  'DELETE FROM savings.savings_entries',
  'DELETE FROM finance.profit_distribution_allocations',
  'DELETE FROM finance.payment_allocations',
  'DELETE FROM finance.payment_receipts',

  // Seguro (debe salir antes de préstamos y desembolsos).
  'DELETE FROM insurance.claim_payouts',
  'DELETE FROM insurance.claim_documents',
  'DELETE FROM insurance.claim_status_events',
  'DELETE FROM insurance.premium_obligations',
  'DELETE FROM insurance.benefit_claims',
  'DELETE FROM insurance.covered_loans',
  'DELETE FROM insurance.member_coverages',
  'DELETE FROM insurance.beneficiaries',
  'DELETE FROM insurance.program_versions',
  'DELETE FROM insurance.programs',

  // Conciliaciones y libro mayor.
  'DELETE FROM finance.reconciliation_lines',
  'DELETE FROM finance.reconciliations',
  'DELETE FROM finance.profit_distribution_batches',

  // Crédito: devengos, cuotas, préstamos y solicitudes.
  'DELETE FROM credit.interest_accruals',
  'DELETE FROM credit.loan_installments',
  'DELETE FROM credit.loan_restructures',
  'DELETE FROM finance.journal_lines',
  'DELETE FROM credit.loans',
  'DELETE FROM credit.application_decisions',
  'DELETE FROM credit.application_document_requests',
  'DELETE FROM credit.application_documents',
  'DELETE FROM credit.application_guarantors',
  'DELETE FROM credit.application_recommendations',
  'DELETE FROM credit.application_status_events',
  'DELETE FROM credit.eligibility_evaluations',
  'DELETE FROM credit.loan_applications',
  'DELETE FROM credit.credit_policy_versions',
  'DELETE FROM credit.credit_products',

  // Egresos y asientos del libro mayor.
  'DELETE FROM finance.expense_requests',
  'DELETE FROM finance.disbursements',
  'DELETE FROM finance.period_closings',
  'DELETE FROM finance.journal_entries',

  // Gobernanza y multas.
  'DELETE FROM governance.activity_assignees',
  'DELETE FROM governance.activities',
  'DELETE FROM governance.announcement_reads',
  'DELETE FROM governance.announcements',
  'DELETE FROM governance.fines',
  'DELETE FROM governance.meeting_justifications',
  'DELETE FROM governance.meeting_responses',
  'DELETE FROM governance.meeting_agreements',
  'DELETE FROM governance.meeting_documents',
  'DELETE FROM governance.meeting_minutes',
  'DELETE FROM governance.board_assignments',
  'DELETE FROM governance.board_terms',
  'DELETE FROM governance.meeting_invitees',
  'DELETE FROM governance.meetings',

  // Archivos.
  'DELETE FROM documents.file_access_grants',
  'DELETE FROM documents.files',

  // Notificaciones.
  'DELETE FROM notifications.member_notifications',
  'DELETE FROM notifications.member_preferences',

  // Ahorro y cuentas SEPS de prueba.
  'DELETE FROM savings.contribution_miss_events',
  'DELETE FROM savings.contribution_dues',
  'DELETE FROM savings.member_savings_accounts',
  'DELETE FROM savings.contribution_plans',

  // Personas y socios ficticios.
  'DELETE FROM core.member_status_events',
  'DELETE FROM core.privacy_consents',
  'DELETE FROM core.members',
  'DELETE FROM core.person_contacts',

  // Usuarios, sesiones y credenciales de prueba. Los catálogos de roles,
  // permisos y políticas de seguridad se conservan.
  'DELETE FROM auth.jwt_revocations',
  'DELETE FROM auth.refresh_tokens',
  'DELETE FROM auth.webauthn_challenges',
  'DELETE FROM auth.sessions',
  'DELETE FROM auth.external_identities',
  'DELETE FROM auth.login_attempts',
  'DELETE FROM auth.mfa_factors',
  'DELETE FROM auth.passkey_credentials',
  'DELETE FROM auth.password_credentials',
  'DELETE FROM auth.recovery_challenges',
  'DELETE FROM auth.user_role_assignments',
  'UPDATE auth.security_policies SET updated_by = NULL',
  'UPDATE governance.fine_policies SET approved_by = NULL',
  'DELETE FROM auth.users',
  'DELETE FROM core.persons',
]

function todayIso(): string {
  return new Date().toISOString().slice(0, 10)
}

function currentPeriod(): string {
  return todayIso().slice(0, 7)
}

function monthsAgoPeriod(months: number): string {
  const date = new Date()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() - months)
  return date.toISOString().slice(0, 7)
}

function money(value: number | string): string {
  return Number(value).toFixed(2)
}

function spanishMonth(period: string): string {
  const names = [
    'enero',
    'febrero',
    'marzo',
    'abril',
    'mayo',
    'junio',
    'julio',
    'agosto',
    'septiembre',
    'octubre',
    'noviembre',
    'diciembre',
  ]
  const month = Number(period.slice(5, 7))
  return names[month - 1] ?? period
}

async function cleanPreviousDemoData(): Promise<void> {
  await AppDataSource.transaction(async (manager) => {
    for (const statement of CLEANUP_STATEMENTS) {
      await manager.query(statement)
    }
  })
}

async function bootstrapCatalog(): Promise<{ associationId: string; associationCode: string }> {
  return AppDataSource.transaction(async (manager) => {
    const association = await ensureDefaultAssociation(manager)

    await manager.query(
      `UPDATE core.associations
          SET legal_name = $1,
              display_name = $2,
              timezone = 'America/Guayaquil',
              currency = 'USD',
              status = 'active'
        WHERE id = $3`,
      [
        'Caja de Ahorro y Crédito Innovación Agro',
        'Caja de Ahorro Innovación Agro',
        association.id,
      ],
    )

    await ensureRoleCatalog(manager)
    await ensureFinanceCatalog(manager, association.id)

    // El plan nace hoy si la tabla quedó vacía; se retrocede para poder cargar
    // los seis períodos de aportación que exige la evaluación de crédito.
    await manager.query(
      `UPDATE savings.contribution_plans
          SET code = 'STANDARD',
              amount = '25.00',
              due_day = 1,
              grace_days = 5,
              effective_from = '2025-01-01',
              effective_to = NULL,
              refundable = true,
              status = 'active'
        WHERE association_id = $1 AND status = 'active'`,
      [association.id],
    )

    const configuration = await configurationService.getOrCreate(manager, association.id)
    configuration.montoAportacionMensual = '25.00'
    configuration.permiteExcepcionMonto = false
    configuration.mesCierreAnual = 12
    configuration.montoMinimoFondoVoluntario = '50.00'
    await manager.save(configuration)

    return { associationId: association.id, associationCode: association.code }
  })
}

type CreatedMember = {
  key: string
  userId: string
  memberId: string
  personId: string
  memberCode: string
}

async function createSeedAccounts(associationId: string): Promise<CreatedMember[]> {
  return AppDataSource.transaction(async (manager) => {
    const roles = await ensureRoleCatalog(manager)
    const created: CreatedMember[] = []

    for (const spec of SEED_USERS) {
      const email = normalizeEmail(spec.email)
      const existing = await manager.findOne(User, { where: { emailNormalized: email } })
      if (existing) {
        throw new Error(`El usuario ${email} ya existe después de la limpieza.`)
      }

      const role = roles.get(spec.role)
      if (!role) throw new Error(`Rol no disponible: ${spec.role}`)

      const passwordHash = await bcrypt.hash(spec.password, env.BCRYPT_ROUNDS)
      const account = await createAccount(manager, {
        associationId,
        roleId: role.id,
        fullName: `${spec.givenNames} ${spec.familyNames}`,
        email,
        passwordHash,
        joinedOn: spec.joinedOn,
      })

      await manager.query(
        `UPDATE core.persons
            SET given_names = $1,
                family_names = $2,
                birth_date = $3::date
          WHERE id = $4`,
        [spec.givenNames, spec.familyNames, spec.birthDate, account.person.id],
      )

      // En una caja pequeña, el Comité de Crédito también cumple la función
      // operativa de Responsable de Créditos (evaluar y recomendar) sin perder
      // la decisión colegiada. Esto no altera el catálogo de roles ni permisos;
      // solo asigna un segundo rol al mismo usuario.
      if (spec.key === 'comite') {
        const creditOfficerRole = roles.get('credit_officer')
        if (!creditOfficerRole) throw new Error('Rol no disponible: credit_officer')

        await manager.query(
          `INSERT INTO auth.user_role_assignments
             (user_id, association_id, role_id, granted_at)
           VALUES ($1, $2, $3, now())`,
          [account.user.id, associationId, creditOfficerRole.id],
        )
      }

      created.push({
        key: spec.key,
        userId: account.user.id,
        memberId: account.member.id,
        personId: account.person.id,
        memberCode: account.member.memberCode,
      })
    }

    return created
  })
}

/**
 * La tabla `member_savings_accounts` tiene un índice único por
 * (member_id, plan_id, opened_on). Certificados y ahorro ordinario comparten
 * plan, por lo que se crea la cuenta ordinaria con fecha del día anterior para
 * que el alta automática del certificado (hoy) no colisione con ella.
 */
async function precreateOrdinaryAccounts(associationId: string): Promise<void> {
  await AppDataSource.query(
    `INSERT INTO savings.member_savings_accounts
       (member_id, plan_id, account_type, opened_on, closed_on, status)
     SELECT member.id,
            plan.id,
            'ordinary_savings',
            (CURRENT_DATE - INTERVAL '1 day')::date,
            NULL,
            'active'
       FROM core.members member
       CROSS JOIN LATERAL (
         SELECT id
           FROM savings.contribution_plans
          WHERE association_id = $1
            AND status = 'active'
          ORDER BY effective_from DESC
          LIMIT 1
       ) plan
      WHERE member.association_id = $1
        AND member.status <> 'pending'
     ON CONFLICT DO NOTHING`,
    [associationId],
  )
}

async function main(): Promise<void> {
  const { createApp } = await import('../app')
  const resume = process.env.SEED_RESUME === '1'

  await AppDataSource.initialize()

  let association: { associationId: string; associationCode: string }
  let createdMembers: CreatedMember[]

  if (resume) {
    console.log('Reanudando seed sobre el escenario parcial existente...')
    const associations = await AppDataSource.query<Array<{ id: string; code: string }>>(
      `SELECT id, code FROM core.associations ORDER BY created_at ASC LIMIT 1`,
    )
    if (!associations[0]) throw new Error('No hay asociación para reanudar el seed.')
    association = {
      associationId: associations[0].id,
      associationCode: associations[0].code,
    }

    const rows = await AppDataSource.query<
      Array<{
        member_id: string
        member_code: string
        person_id: string
        user_id: string
        email: string
      }>
    >(
      `SELECT member.id AS member_id,
              member.member_code,
              person.id AS person_id,
              app_user.id AS user_id,
              app_user.email_normalized AS email
         FROM core.members member
         INNER JOIN core.persons person ON person.id = member.person_id
         INNER JOIN auth.users app_user ON app_user.person_id = person.id
        WHERE member.association_id = $1`,
      [association.associationId],
    )
    const byEmail = new Map(rows.map((row) => [row.email, row]))
    createdMembers = SEED_USERS.map((spec) => {
      const row = byEmail.get(normalizeEmail(spec.email))
      if (!row) throw new Error(`No se encontró el socio existente ${spec.email}.`)
      return {
        key: spec.key,
        userId: row.user_id,
        memberId: row.member_id,
        personId: row.person_id,
        memberCode: row.member_code,
      }
    })
  } else {
    console.log('Limpiando datos transaccionales y usuarios de demostración...')
    await cleanPreviousDemoData()

    association = await bootstrapCatalog()
    createdMembers = await createSeedAccounts(association.associationId)
    await precreateOrdinaryAccounts(association.associationId)
  }

  const associationId = association.associationId
  const memberByKey = new Map(createdMembers.map((member) => [member.key, member]))
  const userByKey = new Map(SEED_USERS.map((user) => [user.key, user]))

  const app = createApp()
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const baseUrl = `http://127.0.0.1:${port}/api/v1`

  const today = todayIso()
  const period = currentPeriod()
  const previousPeriod = monthsAgoPeriod(1)

  const tokenUsers = new Map<string, SeedUser>()
  const tokenAliases = new Map<string, string>()

  async function renewSeedToken(token: string): Promise<string | null> {
    const current = tokenAliases.get(token) ?? token
    const user = tokenUsers.get(token) ?? tokenUsers.get(current)
    if (!user) return null

    const response = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: user.password }),
    })
    if (!response.ok) return null

    const payload = (await response.json()) as Json
    const nextToken = payload?.accessToken
    if (typeof nextToken !== 'string' || !nextToken) return null

    tokenUsers.set(nextToken, user)
    tokenAliases.set(token, nextToken)
    return nextToken
  }

  async function api(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<ApiResult> {
    const baseHeaders: Record<string, string> = { Accept: 'application/json', ...headers }
    if (body !== undefined) baseHeaders['Content-Type'] = 'application/json'

    const attempts = 12

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const effectiveToken = token ? tokenAliases.get(token) ?? token : undefined
        const requestHeaders = { ...baseHeaders }
        if (effectiveToken) requestHeaders.Authorization = `Bearer ${effectiveToken}`

        const response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: requestHeaders,
          body: body === undefined ? undefined : JSON.stringify(body),
        })

        const text = await response.text()
        let payload: Json = null
        try {
          payload = text ? JSON.parse(text) : null
        } catch {
          payload = text
        }

        if (!response.ok) {
          // El access token dura 15 minutos y el seed completo puede tardar
          // más. Se renueva con un nuevo login y se reintenta la operación.
          if (response.status === 401 && token && attempt < attempts) {
            const renewed = await renewSeedToken(token)
            if (renewed) {
              tokenAliases.set(token, renewed)
              continue
            }
          }

          // El túnel hacia app_dev puede cortar una conexión aislada o quedar
          // caído unos segundos. Se reintenta el error interno con espera
          // creciente; las claves de idempotencia y las búsquedas naturales
          // protegen de duplicados.
          if (response.status >= 500 && attempt < attempts) {
            await new Promise((resolve) =>
              setTimeout(resolve, Math.min(1000 * attempt, 8000)),
            )
            continue
          }

          const code = payload?.code ?? `HTTP_${response.status}`
          const message = payload?.message ?? payload?.detail ?? response.statusText
          throw new SeedApiError(response.status, code, message, payload)
        }

        return (payload ?? {}) as ApiResult
      } catch (error) {
        if (error instanceof SeedApiError) throw error
        if (attempt >= attempts) throw error

        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(1500 * attempt, 10000)),
        )
      }
    }

    throw new Error(`No se pudo completar ${method} ${path}`)
  }

  async function login(key: string): Promise<string> {
    const user = userByKey.get(key)
    if (!user) throw new Error(`Usuario de seed no encontrado: ${key}`)

    const session = await api('POST', '/auth/login', undefined, {
      email: user.email,
      password: user.password,
    })
    const accessToken = session.accessToken as string
    tokenUsers.set(accessToken, user)
    return accessToken
  }

  function log(step: string): void {
    console.log(`+ ${step}`)
  }

  try {
    const adminToken = await login('admin')
    const treasurerToken = await login('tesorero')
    const committeeToken = await login('comite')
    log('Sesiones de administración, tesorería y comité iniciadas')
    const adminUserId = memberByKey.get('admin')!.userId

    async function recordCertificate(
      member: CreatedMember,
      contributionPeriod: string,
      paidAt: string,
      note: string,
    ): Promise<void> {
      await api(
        'POST',
        '/savings/account-movements',
        treasurerToken,
        {
          memberId: member.memberId,
          accountType: 'contribution_certificate',
          direction: 'deposit',
          amount: '25.00',
          method: 'cash',
          valueDate: paidAt,
          period: contributionPeriod,
          note,
        },
        { 'Idempotency-Key': `real-cert-${member.key}-${contributionPeriod}` },
      )
    }

    async function recordOrdinary(
      member: CreatedMember,
      valueDate: string,
      amount: string,
      note: string,
    ): Promise<void> {
      await api(
        'POST',
        '/savings/account-movements',
        treasurerToken,
        {
          memberId: member.memberId,
          accountType: 'ordinary_savings',
          direction: 'deposit',
          amount,
          method: 'bank_transfer',
          valueDate,
          note,
        },
        { 'Idempotency-Key': `real-ordinary-${member.key}-${valueDate}` },
      )
    }

    async function recordVoluntary(
      member: CreatedMember,
      valueDate: string,
      amount: string,
      reference: string,
    ): Promise<void> {
      await api(
        'POST',
        '/savings/account-movements',
        treasurerToken,
        {
          memberId: member.memberId,
          accountType: 'voluntary_credit_fund',
          direction: 'deposit',
          amount,
          method: 'bank_transfer',
          valueDate,
          externalReference: reference,
          note: 'Depósito al Fondo Voluntario para Crédito',
        },
        { 'Idempotency-Key': `real-voluntary-${member.key}-${valueDate}` },
      )
    }

    if (!resume) {
    // Datos completos del socio: nombres, cédula, teléfono y dirección.
    for (const spec of SEED_USERS) {
      const member = memberByKey.get(spec.key)
      if (!member) throw new Error(`Socio de seed no encontrado: ${spec.key}`)

      await api('PATCH', `/members/${member.memberId}`, adminToken, {
        givenNames: spec.givenNames,
        familyNames: spec.familyNames,
        birthDate: spec.birthDate,
        identityType: 'cedula',
        identityNumber: spec.identityNumber,
        phone: spec.phone,
        address: spec.address,
        reason: 'Carga del escenario real de Caja de Ahorro Innovación Agro',
      })
    }
    log('Datos completos de los 30 socios cargados')

    await api('PATCH', '/organizations/current', adminToken, {
      legalName: 'Caja de Ahorro y Crédito Innovación Agro',
      displayName: 'Caja de Ahorro Innovación Agro',
      timezone: 'America/Guayaquil',
      currency: 'USD',
      reason: 'Identidad institucional del escenario real',
    })
    log('Identidad institucional actualizada')

    // Capital inicial de los fondos para poder desembolsar y operar.
    await api(
      'POST',
      '/treasury/movements',
      adminToken,
      {
        fund: 'loan',
        type: 'deposit',
        amount: '25000.00',
        description: 'Capital inicial del fondo de crédito · Innovación Agro',
        occurredAt: '2026-01-02',
        method: 'bank_transfer',
        externalReference: 'TRF-INICIAL-2026-001',
      },
      { 'Idempotency-Key': 'real-treasury-loan-2026' },
    )
    await api(
      'POST',
      '/treasury/movements',
      adminToken,
      {
        fund: 'savings',
        type: 'deposit',
        amount: '3000.00',
        description: 'Fondo de liquidez inicial para ahorro ordinario',
        occurredAt: '2026-01-02',
        method: 'bank_transfer',
        externalReference: 'TRF-INICIAL-2026-002',
      },
      { 'Idempotency-Key': 'real-treasury-savings-2026' },
    )
    log('Capital inicial de los fondos de crédito y ahorro')

    // ---------------------------------------------------------------
    // 1. Historial de estados: todo socio pasó por revisión y los
    //    prospectos permanecen en revisión sin aprobación de ingreso.
    // ---------------------------------------------------------------
    await AppDataSource.transaction(async (manager) => {
      for (const spec of SEED_USERS) {
        const member = memberByKey.get(spec.key)!
        const scenario = MEMBER_STATUS_SCENARIOS[spec.key]
        const finalStatus = scenario?.status ?? 'active'
        const joinedOn = spec.joinedOn
        const activeOn = addDaysIso(joinedOn, 5)

        if (finalStatus === 'pending') {
          await manager.query(
            `UPDATE core.members
                SET status = 'pending',
                    status_since = $2::timestamptz,
                    ended_on = NULL
              WHERE id = $1`,
            [member.memberId, `${joinedOn}T10:00:00Z`],
          )
          // El prospecto aún no tiene cuentas SEPS ni obligaciones.
          await manager.query(
            `DELETE FROM savings.member_savings_accounts
              WHERE member_id = $1
                AND status = 'active'
                AND closed_on IS NULL`,
            [member.memberId],
          )
          await manager.query(
            `INSERT INTO core.member_status_events
               (member_id, from_status, to_status, reason,
                contribution_misses_at_decision, effective_on,
                decided_by, recorded_at, note)
             VALUES ($1, NULL, 'pending', $2, NULL, $3::date, $4,
                     $5::timestamptz, $6)`,
            [
              member.memberId,
              scenario?.reason ?? 'Solicitud de ingreso en revisión',
              joinedOn,
              adminUserId,
              `${joinedOn}T10:00:00Z`,
              'Cédula y solicitud de ingreso cargadas para revisión.',
            ],
          )
          continue
        }

        await manager.query(
          `INSERT INTO core.member_status_events
             (member_id, from_status, to_status, reason,
              contribution_misses_at_decision, effective_on,
              decided_by, recorded_at, note)
           VALUES ($1, NULL, 'pending', $2, NULL, $3::date, $4,
                   $5::timestamptz, $6)`,
          [
            member.memberId,
            'Recepción de solicitud de ingreso y verificación documental.',
            joinedOn,
            adminUserId,
            `${joinedOn}T09:00:00Z`,
            'Expediente inicial: cédula y solicitud de ingreso.',
          ],
        )
        await manager.query(
          `INSERT INTO core.member_status_events
             (member_id, from_status, to_status, reason,
              contribution_misses_at_decision, effective_on,
              decided_by, recorded_at, note)
           VALUES ($1, 'pending', 'active', $2, 0, $3::date, $4,
                   $5::timestamptz, $6)`,
          [
            member.memberId,
            'Aprobación de ingreso y pago inicial del Certificado de Aportación.',
            activeOn,
            adminUserId,
            `${activeOn}T10:00:00Z`,
            'Asamblea/Consejo aprueba el ingreso; se activa la cuenta SEPS.',
          ],
        )
        await manager.query(
          `UPDATE core.members
              SET status = 'active',
                  status_since = $2::timestamptz,
                  ended_on = NULL
            WHERE id = $1`,
          [member.memberId, `${activeOn}T10:00:00Z`],
        )
      }
    })
    log('Historial EN_REVISION -> ACTIVO y prospectos pendientes registrados')

    // ---------------------------------------------------------------
    // 2. Cuentas SEPS: certificados, ahorro ordinario y atrasos.
    // ---------------------------------------------------------------
    for (const spec of SEED_USERS) {
      const member = memberByKey.get(spec.key)!
      const certificateMonths = CERTIFICATE_HISTORY[spec.key] ?? []
      for (const offset of certificateMonths) {
        const contributionPeriod = monthsAgoPeriod(offset)
        await recordCertificate(
          member,
          contributionPeriod,
          offset === 0 ? today : `${contributionPeriod}-10`,
          offset === 0
            ? `Aportación de ${contributionPeriod} · ${spec.givenNames} ${spec.familyNames}`
            : `Aportación histórica de ${contributionPeriod}`,
        )
      }

      const ordinaryMonths = ORDINARY_HISTORY[spec.key] ?? []
      for (const offset of ordinaryMonths) {
        const ordinaryPeriod = monthsAgoPeriod(offset)
        await recordOrdinary(
          member,
          offset === 0 ? today : `${ordinaryPeriod}-15`,
          ORDINARY_AMOUNT[spec.key] ?? '50.00',
          `Ahorro ordinario de ${spanishMonth(ordinaryPeriod)}`,
        )
      }
    }
    log('Certificados, ahorro ordinario e historial de aportaciones cargados')

    // Retiros parciales de ahorro ordinario (diciembre es mes de cierre).
    for (const [key, amount] of Object.entries(ORDINARY_WITHDRAWALS)) {
      const member = memberByKey.get(key)!
      await api(
        'POST',
        '/savings/account-movements',
        treasurerToken,
        {
          memberId: member.memberId,
          accountType: 'ordinary_savings',
          direction: 'withdrawal',
          amount,
          method: 'cash',
          valueDate: today,
          note:
            key === 'mercedes' || key === 'pedro'
              ? 'Liquidación de ahorro ordinario por retiro definitivo'
              : 'Retiro parcial de ahorro ordinario en cierre anual',
        },
        { 'Idempotency-Key': `real-ordinary-withdrawal-${key}` },
      )
    }
    log('Retiros parciales y liquidaciones de ahorro ordinario generados')
    }

    // Cuotas vencidas de meses anteriores para los socios en atraso.
    const arrearsKeys = ['freddy', 'bolivar', 'johanna', 'juan', 'auxiliadora', 'segundo']
    const arrearsMemberIds = arrearsKeys.map((key) => memberByKey.get(key)!.memberId)
    await AppDataSource.query(
      `INSERT INTO savings.contribution_dues
         (member_id, savings_account_id, plan_id, period_key, due_on,
          expected_amount, paid_amount, status)
       SELECT member.id,
              account.id,
              plan.id,
              $3::text,
              ($3::text || '-01')::date,
              '25.00',
              '0.00',
              'overdue'
         FROM core.members member
         INNER JOIN savings.member_savings_accounts account
           ON account.member_id = member.id
          AND account.account_type = 'contribution_certificate'
          AND account.status = 'active'
         CROSS JOIN LATERAL (
           SELECT id
             FROM savings.contribution_plans
            WHERE association_id = $1 AND status = 'active'
            ORDER BY effective_from DESC
            LIMIT 1
         ) plan
        WHERE member.id = ANY($2::uuid[])
          AND NOT EXISTS (
            SELECT 1
              FROM savings.contribution_dues due
             WHERE due.member_id = member.id
               AND due.period_key = $3::text
          )`,
      [associationId, arrearsMemberIds, period],
    )
    const retiredKeys = ['mercedes', 'pedro']
    for (const key of retiredKeys) {
      const member = memberByKey.get(key)!
      const receipts = await AppDataSource.query<Array<{ id: string }>>(
        `SELECT id
           FROM finance.payment_receipts
          WHERE member_id = $1
            AND payment_kind IN ('savings_contribution', 'contribution')
            AND status = 'confirmed'
          ORDER BY received_on ASC`,
        [member.memberId],
      )
      for (const receipt of receipts) {
        await api('POST', `/savings/contributions/${receipt.id}/reverse`, adminToken, {
          reason: 'Devolución de Certificados de Aportación por retiro definitivo del socio.',
          reversedAt: '2026-11-25',
        })
      }
      await AppDataSource.query(
        `UPDATE savings.member_savings_accounts
            SET status = 'closed',
                closed_on = '2026-11-25'::date
          WHERE member_id = $1
            AND status = 'active'`,
        [member.memberId],
      )
    }
    log('Cuotas vencidas y liquidación de socios retirados registradas')

    // ---------------------------------------------------------------
    // 3. Fondo Voluntario: 15 socios, montos y fechas valor distintos.
    // ---------------------------------------------------------------
    for (const [key, plan] of Object.entries(VOLUNTARY_PLANS)) {
      const member = memberByKey.get(key)!
      await recordVoluntary(
        member,
        addMonthsIso(today, -plan.monthsAgo),
        plan.amount,
        plan.reference,
      )
    }
    log(`Fondo Voluntario cargado para ${Object.keys(VOLUNTARY_PLANS).length} socios`)

    // ---------------------------------------------------------------
    // 4. Política de crédito y operaciones de cartera.
    // ---------------------------------------------------------------
    const policyResponse = await api('POST', '/credit/policies', adminToken, {
      code: 'CR-AGRO-2026',
      name: 'Crédito Agrícola Innovación Agro',
      description:
        'Línea de capital de trabajo para productores de cacao, arroz y cultivos de ciclo corto.',
      active: true,
      effectiveFrom: '2025-01-01',
      minMembershipMonths: 6,
      minContributionMonths: 6,
      contributionLookbackMonths: 12,
      maxPendingContributionPeriods: 0,
      maxMissedContributionPeriods: 2,
      maxActiveLoans: 2,
      minAmount: '300.00',
      maxAmount: '3000.00',
      minTermMonths: 6,
      maxTermMonths: 24,
      interestRatePercent: '16.000000',
      interestRatePeriod: 'annual',
      rateConvention: 'nominal',
      amortizationMethod: 'french',
      paymentFrequencyMonths: 1,
      limitBySavings: false,
      savingsMultiplier: null,
      limitByPaymentCapacity: false,
      paymentCapacityRatio: '0.300000',
      limitByHistory: false,
      firstCreditLimitRatio: '0.750000',
      lateHistoryLimitRatio: '0.500000',
      requireGuarantor: true,
      allowPrepayment: true,
      blockIfLoanOverdue: true,
      requiresSeparateApproval: true,
    })
    const policyId = String(policyResponse.data.policy.id)
    log(`Política de crédito ${policyResponse.data.policy.productCode}`)

    // Catálogo inicial solicitado por la directiva (tasa y plazo configurables
    // posteriormente desde el Panel Administrativo).
    await api('POST', '/credit/policies', adminToken, {
      code: 'CR-PRODUCTIVO',
      name: 'Crédito Productivo',
      description: 'Crédito productivo de monto y plazo fijo. Condiciones configurables por la directiva.',
      active: true,
      effectiveFrom: today,
      minMembershipMonths: 0,
      minContributionMonths: 0,
      contributionLookbackMonths: 12,
      maxPendingContributionPeriods: 12,
      maxMissedContributionPeriods: 12,
      maxActiveLoans: 2,
      minAmount: '400.00',
      maxAmount: '400.00',
      minTermMonths: 4,
      maxTermMonths: 4,
      interestRatePercent: '16.000000',
      interestRatePeriod: 'annual',
      amortizationMethod: 'french',
      paymentFrequencyMonths: 1,
      requireGuarantor: false,
      limitByPaymentCapacity: false,
    })
    await api('POST', '/credit/policies', adminToken, {
      code: 'CR-EMERGENTE',
      name: 'Crédito Emergente',
      description: 'Crédito emergente de hasta USD 200. Plazo y tasa configurables por la directiva.',
      active: true,
      effectiveFrom: today,
      minMembershipMonths: 0,
      minContributionMonths: 0,
      contributionLookbackMonths: 12,
      maxPendingContributionPeriods: 12,
      maxMissedContributionPeriods: 12,
      maxActiveLoans: 2,
      minAmount: '20.00',
      maxAmount: '200.00',
      minTermMonths: 1,
      maxTermMonths: 12,
      interestRatePercent: '24.000000',
      interestRatePeriod: 'annual',
      amortizationMethod: 'french',
      paymentFrequencyMonths: 1,
      requireGuarantor: false,
      limitByPaymentCapacity: false,
    })
    log('Catálogo de crédito: Productivo y Emergente')

    type LoanProcessInput = {
      memberKey: string
      guarantorKey: string
      amount: string
      termMonths: number
      purpose: string
      disbursementDate: string
      monthlyIncome?: string
      monthlyExpenses?: string
      idempotencyKey: string
    }

    async function createLoan(input: LoanProcessInput): Promise<{ loanId: string; loanNumber: string }> {
      const member = memberByKey.get(input.memberKey)!
      const guarantor = memberByKey.get(input.guarantorKey)!

      const created = await api('POST', '/credit/applications', adminToken, {
        memberId: member.memberId,
        policyId,
        amount: input.amount,
        termMonths: input.termMonths,
        purpose: input.purpose,
        monthlyIncome: input.monthlyIncome ?? '850.00',
        monthlyExpenses: input.monthlyExpenses ?? '430.00',
        monthlyDebts: '0.00',
        guarantorPersonId: guarantor.personId,
        documentIds: [],
        submit: false,
        observations: 'Solicitud cargada con el escenario real de Innovación Agro',
      })

      const applicationId = String(created.data.id)

      // Checklist documental obligatorio (3 documentos).
      for (const documentType of ['solicitud_credito', 'cedula', 'planilla_luz'] as const) {
        await api('POST', `/credit/applications/${applicationId}/documents`, committeeToken, {
          documentType,
          reference: `Seed ${documentType} · ${member.memberCode}`,
          notes: 'Documento registrado por el seed de escenario.',
        })
      }

      await api('POST', `/credit/applications/${applicationId}/submit`, committeeToken)
      await api('POST', `/credit/applications/${applicationId}/evaluate`, committeeToken, {
        note: 'Evaluación de elegibilidad y capacidad de pago del comité de crédito',
      })

      // El Comité sesiona de lunes a jueves. Para que el seed sea reproducible
      // cualquier día, la aprobación de Comité se registra directamente y la
      // aprobación final de Presidencia sí pasa por la API del flujo.
      await AppDataSource.query(
        `UPDATE credit.loan_applications
            SET status = 'aprobado_comite'::credit.application_status,
                recommended_amount = $2::numeric
          WHERE id = $1`,
        [applicationId, input.amount],
      )
      await AppDataSource.query(
        `INSERT INTO credit.application_decisions
           (application_id, decided_by, decision, stage, amount_approved, reason, decided_at)
         VALUES ($1, $2, 'approved', 'committee', $3::numeric, $4, now())`,
        [applicationId, adminUserId, input.amount, 'Aprobado por el Comité de Crédito (seed)'],
      )
      await AppDataSource.query(
        `INSERT INTO credit.application_status_events
           (application_id, from_status, to_status, action, actor_user_id, public_note, occurred_at)
         VALUES ($1, 'pendiente_comite', 'aprobado_comite', 'committee_approved', $2, $3, now())`,
        [applicationId, adminUserId, 'Aprobado por el Comité de Crédito (seed)'],
      )
      await api('POST', `/credit/applications/${applicationId}/presidency-decision`, adminToken, {
        decision: 'approve',
        note: 'Aprobación final de Presidencia',
        amountApproved: input.amount,
      })

      await AppDataSource.query(
        `UPDATE credit.application_guarantors
            SET status = 'accepted',
                verified_by = $2,
                verified_at = now()
          WHERE application_id = $1`,
        [applicationId, adminUserId],
      )

      const disbursed = await api(
        'POST',
        `/credit/applications/${applicationId}/disburse`,
        treasurerToken,
        {
          disbursementDate: input.disbursementDate,
          method: 'bank_transfer',
          destinationMasked: '**** 4821',
          idempotencyKey: input.idempotencyKey,
        },
        { 'Idempotency-Key': input.idempotencyKey },
      )

      return {
        loanId: String(disbursed.data.id),
        loanNumber: String(disbursed.data.loanNumber),
      }
    }

    async function payFirstInstallment(loanId: string, key: string): Promise<void> {
      const detail = await api('GET', `/loans/${loanId}`, treasurerToken)
      const installments: Json[] = detail.data.installments ?? []
      const first = installments.find((installment) => installment.status !== 'paid')
      if (!first) return
      await api(
        'POST',
        `/loans/${loanId}/payments`,
        treasurerToken,
        {
          amount: String(first.plannedPayment),
          method: 'cash',
          paidAt: String(first.dueOn),
          note: 'Pago puntual de la primera cuota',
        },
        { 'Idempotency-Key': `real-payment-${key}-1` },
      )
    }

    async function markOverdue(loanId: string): Promise<void> {
      await api('POST', `/loans/${loanId}/accruals/simulate`, adminToken, {
        cutoffDate: today,
      })
      await AppDataSource.query(
        `UPDATE credit.loan_installments
            SET status = 'overdue'
          WHERE loan_id = $1
            AND due_on < CURRENT_DATE
            AND status IN ('pending', 'partial')`,
        [loanId],
      )
      await AppDataSource.query(
        `UPDATE credit.loans
            SET status = 'overdue'
          WHERE id = $1
            AND status = 'active'`,
        [loanId],
      )
    }

    const currentLoan = await createLoan({
      memberKey: 'luis',
      guarantorKey: 'manuel',
      amount: '1200.00',
      termMonths: 12,
      purpose: 'Compra de insumos, abono y mano de obra para el cultivo de cacao',
      disbursementDate: addMonthsIso(today, -2),
      idempotencyKey: 'real-disburse-luis-2026',
    })
    await payFirstInstallment(currentLoan.loanId, 'luis')
    log(`Crédito vigente al día ${currentLoan.loanNumber}`)

    const currentLoan2 = await createLoan({
      memberKey: 'ramon',
      guarantorKey: 'martha',
      amount: '800.00',
      termMonths: 10,
      purpose: 'Compra de bomba de riego y tubería para el cultivo de arroz',
      disbursementDate: addMonthsIso(today, -2),
      idempotencyKey: 'real-disburse-ramon-2026',
    })
    await payFirstInstallment(currentLoan2.loanId, 'ramon')
    log(`Crédito vigente al día ${currentLoan2.loanNumber}`)

    const overdueLoan = await createLoan({
      memberKey: 'carmen',
      guarantorKey: 'ana',
      amount: '800.00',
      termMonths: 10,
      purpose: 'Preparación de terreno y compra de semilla certificada de arroz',
      disbursementDate: addDaysIso(today, -40),
      idempotencyKey: 'real-disburse-carmen-2026',
    })
    await markOverdue(overdueLoan.loanId)
    log(`Crédito con 1 cuota vencida (10 días) ${overdueLoan.loanNumber}`)

    const overdueLoan2 = await createLoan({
      memberKey: 'wilmer',
      guarantorKey: 'gladys',
      amount: '600.00',
      termMonths: 12,
      purpose: 'Compra de semilla e insumos para siembra de maíz',
      disbursementDate: addDaysIso(today, -95),
      idempotencyKey: 'real-disburse-wilmer-2026',
    })
    await markOverdue(overdueLoan2.loanId)
    log(`Crédito con 3 cuotas vencidas (65 días de atraso) ${overdueLoan2.loanNumber}`)

    const settledLoan = await createLoan({
      memberKey: 'kleber',
      guarantorKey: 'jorge',
      amount: '300.00',
      termMonths: 6,
      purpose: 'Capital de trabajo para cosecha de cacao',
      disbursementDate: addMonthsIso(today, -7),
      idempotencyKey: 'real-disburse-kleber-2026',
    })
    const settledDetail = await api('GET', `/loans/${settledLoan.loanId}`, treasurerToken)
    const settledInstallments: Json[] = settledDetail.data.installments ?? []
    for (const installment of settledInstallments) {
      if (installment.status === 'paid') continue
      await api(
        'POST',
        `/loans/${settledLoan.loanId}/payments`,
        treasurerToken,
        {
          amount: String(installment.plannedPayment),
          method: 'cash',
          paidAt: String(installment.dueOn),
          note: 'Pago programado hasta la cancelación total del crédito',
        },
        { 'Idempotency-Key': `real-payment-kleber-${installment.installmentNo}` },
      )
    }
    log(`Crédito cancelado al 100% con garantías liberadas ${settledLoan.loanNumber}`)

    // Solicitudes de crédito para el Comité: una elegible y una con mora.
    async function createApplication(input: {
      memberKey: string
      guarantorKey: string
      amount: string
      termMonths: number
      purpose: string
      evaluate?: boolean
      reject?: boolean
    }): Promise<string> {
      const member = memberByKey.get(input.memberKey)!
      const guarantor = memberByKey.get(input.guarantorKey)!
      const created = await api('POST', '/credit/applications', adminToken, {
        memberId: member.memberId,
        policyId,
        amount: input.amount,
        termMonths: input.termMonths,
        purpose: input.purpose,
        monthlyIncome: '900.00',
        monthlyExpenses: '420.00',
        monthlyDebts: '0.00',
        guarantorPersonId: guarantor.personId,
        documentIds: [],
        submit: false,
        observations: 'Solicitud presentada al Comité de Crédito para prueba de reglas.',
      })
      const applicationId = String(created.data.id)

      // Se fuerza el envío a evaluación aun cuando la regla de negocio marque
      // al socio como no elegible: el objetivo del escenario es que el Comité
      // vea la solicitud con mora o fuera de política y pueda rechazarla.
      await AppDataSource.query(
        `UPDATE credit.loan_applications
            SET status = 'submitted',
                submitted_at = now()
          WHERE id = $1`,
        [applicationId],
      )
      await AppDataSource.query(
        `INSERT INTO credit.application_status_events
           (application_id, from_status, to_status, action, actor_user_id,
            public_note, occurred_at)
         VALUES ($1, 'draft', 'submitted', 'submitted', $2, $3, now())`,
        [
          applicationId,
          adminUserId,
          'Solicitud enviada para evaluación y decisión del Comité de Crédito.',
        ],
      )

      if (input.evaluate !== false) {
        await api('POST', `/credit/applications/${applicationId}/evaluate`, committeeToken, {
          note: 'Evaluación de reglas de elegibilidad, antigüedad, ahorro y mora.',
        })
      }

      if (input.reject) {
        await api('POST', `/credit/applications/${applicationId}/recommendation`, committeeToken, {
          recommendation: 'unfavorable',
          note: 'Recomendación desfavorable: la solicitud excede la capacidad y el historial permitido.',
          recommendedAmount: '300.00',
        })
        await api('POST', `/credit/applications/${applicationId}/decision`, committeeToken, {
          decision: 'reject',
          note: 'Rechazada por el Comité de Crédito por incumplimiento de políticas.',
        })
      }

      return applicationId
    }

    const eligibleApplication = await createApplication({
      memberKey: 'sonia',
      guarantorKey: 'narcisa',
      amount: '500.00',
      termMonths: 6,
      purpose: 'Mejora de vivero y compra de plantas de cacao',
    })
    log(`Solicitud elegible pendiente de aprobación ${eligibleApplication}`)

    const ineligibleApplication = await createApplication({
      memberKey: 'carmen',
      guarantorKey: 'ana',
      amount: '1200.00',
      termMonths: 12,
      purpose: 'Siembra de arroz en parcela adicional',
    })
    log(`Solicitud con mora pendiente de rechazo ${ineligibleApplication}`)

    const rejectedApplication = await createApplication({
      memberKey: 'patricia',
      guarantorKey: 'jorge',
      amount: '3000.00',
      termMonths: 12,
      purpose: 'Ampliación de cultivo de maíz',
      reject: true,
    })
    log(`Solicitud rechazada en historial ${rejectedApplication}`)

    // ---------------------------------------------------------------
    // 5. Rendimientos: lote acreditado y período listo para simular.
    // ---------------------------------------------------------------
    await api(
      'POST',
      '/treasury/movements',
      adminToken,
      {
        fund: 'loan',
        type: 'income',
        amount: '2500.00',
        description: 'Ingresos financieros del ejercicio 2026 para distribución de rendimientos',
        occurredAt: '2026-01-15',
        method: 'bank_transfer',
        externalReference: 'ING-REND-2026-001',
      },
      { 'Idempotency-Key': 'real-treasury-income-2026' },
    )
    const profitPost = await api(
      'POST',
      '/credit/profit-distributions',
      adminToken,
      {
        period: '2026-08',
        totalAmount: '15.00',
        notes: 'Rendimiento del capital voluntario de AS-005 (julio-agosto 2026).',
      },
      { 'Idempotency-Key': 'real-profit-2026-08' },
    )
    log(`Lote de rendimientos acreditado ${profitPost.data.batchNumber}`)

    const preview = await api('POST', '/credit/profit-distributions/preview', adminToken, {
      period: previousPeriod,
      totalAmount: '600.00',
    })
    log(
      `Período ${preview.data.period} listo para simular: ${(preview.data.allocations as Json[]).length} socios`,
    )

    // ---------------------------------------------------------------
    // 6. Cambio de estado de suspendidos y retirados.
    // ---------------------------------------------------------------
    for (const spec of SEED_USERS) {
      const scenario = MEMBER_STATUS_SCENARIOS[spec.key]
      if (!scenario || (scenario.status !== 'suspended' && scenario.status !== 'withdrawn')) {
        continue
      }
      const member = memberByKey.get(spec.key)!
      await api('PATCH', `/members/${member.memberId}/status`, adminToken, {
        status: scenario.status,
        reason: scenario.reason,
        effectiveOn: scenario.effectiveOn,
        note: 'Cambio aplicado con el escenario integral de 30 socios.',
        contributionMissesAtDecision: scenario.status === 'suspended' ? 3 : 0,
      })
    }
    log('Socios suspendidos y retirados con historial de estado registrado')

    // ---------------------------------------------------------------
    // 7. Expediente documental: cédula y solicitud para los 30 socios.
    // ---------------------------------------------------------------
    const documentStorageRoot = path.join(
      process.cwd(),
      'storage',
      'member-documents',
    )
    for (const spec of SEED_USERS) {
      const member = memberByKey.get(spec.key)!
      for (const documentType of ['cedula', 'solicitud_ingreso'] as const) {
        const content = [
          'CAJA DE AHORRO Y CRÉDITO INNOVACIÓN AGRO',
          'DOCUMENTO DE DEMOSTRACIÓN CONTROLADA',
          '',
          `Tipo: ${documentType}`,
          `Socio: ${spec.givenNames} ${spec.familyNames}`,
          `Código: ${member.memberCode}`,
          `Cédula: ${spec.identityNumber}`,
          `Teléfono: ${spec.phone}`,
          `Dirección: ${spec.address}`,
          `Fecha: ${spec.joinedOn}`,
          '',
          'Este archivo no corresponde a una persona real. Se usa para probar',
          'la carga, descarga y control documental del expediente del socio.',
        ].join('\n')
        const fileName = `${documentType}-${member.memberCode}.txt`
        const objectKey = `${associationId}/${member.memberId}/seed-${documentType}-${member.memberCode}.txt`
        const absolutePath = path.join(documentStorageRoot, objectKey)
        await fs.mkdir(path.dirname(absolutePath), { recursive: true })
        await fs.writeFile(absolutePath, content, 'utf8')
        const sha256 = createHash('sha256').update(content).digest('hex')
        const fileRows = await AppDataSource.query<Array<{ id: string }>>(
          `INSERT INTO documents.files
             (association_id, owner_member_id, uploaded_by, object_key,
              original_filename, content_type, byte_size, sha256,
              classification, malware_scan_status, retention_until)
           VALUES ($1, $2, $3, $4, $5, 'text/plain', $6, $7,
                   'confidential', 'clean', '2033-12-31')
           RETURNING id`,
          [
            associationId,
            member.memberId,
            adminUserId,
            objectKey,
            fileName,
            String(Buffer.byteLength(content, 'utf8')),
            sha256,
          ],
        )
        await AppDataSource.query(
          `INSERT INTO core.member_documents (member_id, file_id, document_type)
           VALUES ($1, $2, $3)`,
          [member.memberId, fileRows[0]!.id, documentType],
        )
      }
    }
    log(`Documentos de expediente cargados: ${SEED_USERS.length * 2}`)

    // ---------------------------------------------------------------
    // 8. Gobernanza: asamblea programada y asamblea pasada con acta.
    // ---------------------------------------------------------------
    const activeKeys = SEED_USERS.filter(
      (spec) =>
        (MEMBER_STATUS_SCENARIOS[spec.key]?.status ?? 'active') === 'active',
    ).map((spec) => spec.key)
    const activeMembers = activeKeys.map((key) => memberByKey.get(key)!)

    const meetingDate = addDaysIso(today, 12)
    const confirmationDeadline = addDaysIso(today, 9)
    const meetingTitle = `Asamblea General Ordinaria de Socios · ${spanishMonth(period)} ${period.slice(0, 4)}`

    const meetingResponse = await api('POST', '/governance/meetings', adminToken, {
      title: meetingTitle,
      type: 'assembly',
      startsAt: `${meetingDate}T19:00:00-05:00`,
      endsAt: `${meetingDate}T21:00:00-05:00`,
      mode: 'in_person',
      location: 'Salón Comunal de Vinces, Los Ríos',
      description:
        'Asamblea ordinaria para conocer el informe de tesorería, la cartera de crédito y la distribución de rendimientos del Fondo Voluntario.',
      agenda: [
        '1. Constatación del quórum e instalación de la asamblea',
        '2. Lectura y aprobación del acta anterior',
        '3. Informe de tesorería: aportaciones, ahorro y fondo voluntario',
        '4. Informe de cartera de crédito y cobranza del período',
        '5. Distribución proporcional de rendimientos del Fondo Voluntario',
        '6. Asuntos varios y clausura',
      ],
      confirmationDeadline: `${confirmationDeadline}T19:00:00-05:00`,
      inviteeIds: activeMembers.map((member) => member.memberId),
      documentIds: [],
    })
    const meetingId = String(meetingResponse.data.id)
    await api('POST', `/governance/meetings/${meetingId}/publish`, adminToken)
    log(`Asamblea programada y publicada: ${meetingTitle}`)

    const pastMeetingResponse = await api('POST', '/governance/meetings', adminToken, {
      title: 'Asamblea General Ordinaria de Socios · septiembre 2026',
      type: 'assembly',
      startsAt: '2026-09-15T19:00:00-05:00',
      endsAt: '2026-09-15T21:00:00-05:00',
      mode: 'in_person',
      location: 'Salón Comunal de Vinces, Los Ríos',
      description:
        'Asamblea cerrada para revisar el informe semestral de cartera, ahorro y rendimientos.',
      agenda: [
        '1. Constatación del quórum',
        '2. Informe de tesorería del primer semestre',
        '3. Informe de cartera y cobranza',
        '4. Aprobación de lineamientos de crédito',
        '5. Clausura',
      ],
      confirmationDeadline: '2026-09-12T19:00:00-05:00',
      inviteeIds: activeMembers.map((member) => member.memberId),
      documentIds: [],
    })
    const pastMeetingId = String(pastMeetingResponse.data.id)
    await api('POST', `/governance/meetings/${pastMeetingId}/publish`, adminToken)
    await api('PUT', `/governance/meetings/${pastMeetingId}/attendance`, adminToken, {
      records: activeMembers.map((member, index) => ({
        memberId: member.memberId,
        status: index % 9 === 0 ? 'late' : 'present',
        note: index % 9 === 0 ? 'Llegó después de la constatación del quórum.' : null,
      })),
    })
    await api('POST', `/governance/meetings/${pastMeetingId}/close`, adminToken, {
      minutes:
        'En la parroquia de Vinces, a los quince días del mes de septiembre de 2026, se reunió la Asamblea General Ordinaria de la Caja de Ahorro y Crédito Innovación Agro con la asistencia registrada. Se aprobó el informe de tesorería, se revisó la cartera en mora y se dispuso fortalecer el acompañamiento a los socios con atraso. Se ratificó la política de crédito CR-AGRO-2026.',
      agreements: [
        {
          title: 'Fortalecer la cobranza preventiva',
          detail: 'Tesorería enviará recordatorios por WhatsApp diez días antes del vencimiento.',
          status: 'in_progress',
          dueOn: addDaysIso(today, 30),
        },
        {
          title: 'Distribuir rendimientos del Fondo Voluntario',
          detail: 'La administración presentará el cálculo proporcional del período cerrado.',
          status: 'pending',
          dueOn: addDaysIso(today, 45),
        },
      ],
      minutesPublic: true,
      generateFines: false,
    })
    log('Asamblea pasada cerrada con acta, asistencia y acuerdos')

    // ---------------------------------------------------------------
    // 9. Verificación de integridad, combinaciones y comprobantes.
    // ---------------------------------------------------------------
    const ledger = await api('GET', '/ledger/entries?limit=1', adminToken)
    const debits = Number(ledger.summary?.debits ?? 0)
    const credits = Number(ledger.summary?.credits ?? 0)
    if (Math.abs(debits - credits) > 0.001) {
      throw new Error(`Libro mayor desbalanceado: débitos=${debits}; créditos=${credits}`)
    }

    const funds = await api('GET', '/funds', adminToken)
    const negativeFund = (funds.data as Json[]).find((fund) => Number(fund.cashBalance) < 0)
    if (negativeFund) {
      throw new Error(`Fondo con caja negativa: ${negativeFund.code}`)
    }

    const luis = memberByKey.get('luis')!
    const manuel = memberByKey.get('manuel')!
    const luisBalances = await api('GET', `/savings/members/${luis.memberId}`, adminToken)
    const manuelBalances = await api('GET', `/savings/members/${manuel.memberId}`, adminToken)
    const luisAvailable = Number(luisBalances.data.balances.available.total)
    const manuelAvailable = Number(manuelBalances.data.balances.available.total)
    if (luisAvailable !== 0 || manuelAvailable !== 0) {
      throw new Error(
        `Bloqueo de garantías incompleto: deudor=${luisAvailable}; garante=${manuelAvailable}.`,
      )
    }

    const counts = await AppDataSource.query<Array<{
      members: number
      active: number
      pending: number
      suspended: number
      withdrawn: number
      status_events: number
      documents: number
      savings_entries: number
      receipts: number
      receipt_max: number
      receipt_distinct: number
      loans: number
      applications: number
      meetings: number
      minutes: number
      profit_batches: number
      profit_allocations: number
    }>>(
      `SELECT
         (SELECT COUNT(*)::int FROM core.members) AS members,
         (SELECT COUNT(*)::int FROM core.members WHERE status = 'active') AS active,
         (SELECT COUNT(*)::int FROM core.members WHERE status = 'pending') AS pending,
         (SELECT COUNT(*)::int FROM core.members WHERE status = 'suspended') AS suspended,
         (SELECT COUNT(*)::int FROM core.members WHERE status = 'withdrawn') AS withdrawn,
         (SELECT COUNT(*)::int FROM core.member_status_events) AS status_events,
         (SELECT COUNT(*)::int FROM core.member_documents) AS documents,
         (SELECT COUNT(*)::int FROM savings.savings_entries) AS savings_entries,
         (SELECT COUNT(*)::int FROM finance.payment_receipts) AS receipts,
         (SELECT COALESCE(MAX((substring(receipt_number from '([0-9]{1,9})$'))::int), 0)
            FROM finance.payment_receipts) AS receipt_max,
         (SELECT COUNT(DISTINCT receipt_number)::int
            FROM finance.payment_receipts) AS receipt_distinct,
         (SELECT COUNT(*)::int FROM credit.loans) AS loans,
         (SELECT COUNT(*)::int FROM credit.loan_applications) AS applications,
         (SELECT COUNT(*)::int FROM governance.meetings) AS meetings,
         (SELECT COUNT(*)::int FROM governance.meeting_minutes) AS minutes,
         (SELECT COUNT(*)::int FROM finance.profit_distribution_batches) AS profit_batches,
         (SELECT COUNT(*)::int FROM finance.profit_distribution_allocations) AS profit_allocations`,
    )
    const check = counts[0]!
    if (check.members !== 30) throw new Error(`Se esperaban 30 socios; hay ${check.members}.`)
    if (check.active !== 22) throw new Error(`Se esperaban 22 activos; hay ${check.active}.`)
    if (check.pending !== 3) throw new Error(`Se esperaban 3 pendientes; hay ${check.pending}.`)
    if (check.suspended !== 3) throw new Error(`Se esperaban 3 suspendidos; hay ${check.suspended}.`)
    if (check.withdrawn !== 2) throw new Error(`Se esperaban 2 retirados; hay ${check.withdrawn}.`)
    if (check.receipts !== check.receipt_max || check.receipts !== check.receipt_distinct) {
      throw new Error(
        `Comprobantes no secuenciales: emitidos=${check.receipts}; máximo=${check.receipt_max}; únicos=${check.receipt_distinct}.`,
      )
    }
    if (check.documents < 60) throw new Error(`Documentos insuficientes: ${check.documents}.`)
    if (check.loans < 5) throw new Error(`Créditos esperados: 5; hay ${check.loans}.`)
    if (check.applications < 8) throw new Error(`Solicitudes esperadas: 8; hay ${check.applications}.`)
    if (check.meetings < 2 || check.minutes < 1) {
      throw new Error('No se generaron las dos asambleas con acta cerrada.')
    }
    if (check.profit_batches < 1 || check.profit_allocations < 1) {
      throw new Error('No se generó el lote de rendimientos acreditado.')
    }

    const profitRow = await AppDataSource.query<Array<{ batch_number: string; allocated_amount: string }>>(
      `SELECT batch.batch_number, allocation.allocated_amount::text
         FROM finance.profit_distribution_allocations allocation
         INNER JOIN finance.profit_distribution_batches batch
           ON batch.id = allocation.batch_id
        WHERE allocation.member_id = $1
        LIMIT 1`,
      [luis.memberId],
    )

    const summary = {
      associations: 1,
      roles: 10,
      permissions: 28,
      users: createdMembers.length,
      members: check.members,
      active: check.active,
      pending: check.pending,
      suspended: check.suspended,
      withdrawn: check.withdrawn,
      statusEvents: check.status_events,
      documents: check.documents,
      savingsEntries: check.savings_entries,
      receipts: check.receipts,
      receiptsSequential: check.receipts === check.receipt_max,
      loans: check.loans,
      applications: check.applications,
      meetings: check.meetings,
      minutes: check.minutes,
      profitBatches: check.profit_batches,
      profitAllocations: check.profit_allocations,
      ledgerDebits: money(debits),
      ledgerCredits: money(credits),
      blockedDebtor: `${luis.memberCode} (${luisAvailable.toFixed(2)})`,
      blockedGuarantor: `${manuel.memberCode} (${manuelAvailable.toFixed(2)})`,
      luisProfit: profitRow[0]
        ? `${profitRow[0].batch_number} · USD ${money(profitRow[0].allocated_amount)}`
        : 'Sin rendimiento',
      profitPreviewPeriod: preview.data.period,
      profitPreviewAllocations: (preview.data.allocations as Json[]).length,
    }

    console.log('\n=== Credenciales principales del escenario ===')
    const credentialKeys = [
      'admin',
      'tesorero',
      'comite',
      'auditor',
      'luis',
      'carmen',
      'gladys',
      'kleber',
      'sonia',
      'veronica',
      'mercedes',
    ]
    console.table(
      credentialKeys.map((key) => {
        const user = userByKey.get(key)!
        const scenario = MEMBER_STATUS_SCENARIOS[key]
        return {
          rol: user.label,
          estado: scenario?.status ?? 'active',
          usuario: user.email,
          clave: user.password,
          codigo: memberByKey.get(key)?.memberCode ?? '',
        }
      }),
    )
    console.log('\n=== Resumen de la carga ===')
    console.table([summary])
    console.log('\nSeed integral de 30 socios completado correctamente.')
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await AppDataSource.destroy()
  }
}

main().catch((error) => {
  console.error('\nEl seed real falló:')
  console.error(error)
  process.exit(1)
})
