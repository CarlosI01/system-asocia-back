/* eslint-disable */
/**
 * Genera entidades TypeORM a partir del esquema real de app_dev.
 * Uso: node scripts/generate-entities.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const { Client } = require('pg')
require('dotenv').config({ path: path.join(__dirname, '..', '.env') })

const OUT_DIR = path.join(__dirname, '..', 'src', 'entities')

const client = new Client({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 15432),
  user: process.env.DB_USERNAME || 'app_user',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_DATABASE || 'app_dev',
})

const IGNORED = new Set(['pg_catalog', 'information_schema', 'public'])

function pascal(value) {
  return value
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}

function camel(value) {
  const p = pascal(value)
  return p.charAt(0).toLowerCase() + p.slice(1)
}

function singular(value) {
  const irregular = {
    people: 'person',
    children: 'child',
    statuses: 'status',
  }
  if (irregular[value]) return irregular[value]
  if (value.endsWith('ies')) return value.slice(0, -3) + 'y'
  if (value.endsWith('sses')) return value.slice(0, -2)
  if (value.endsWith('ses')) return value.slice(0, -2)
  if (value.endsWith('s') && !value.endsWith('ss')) return value.slice(0, -1)
  return value
}

function classNameFor(schema, table) {
  return pascal(singular(table))
}

function enumNameFor(schema, type) {
  return pascal(schema) + pascal(type)
}

function isEnumColumn(col) {
  return col.data_type === 'USER-DEFINED'
}

function columnTsType(col) {
  if (isEnumColumn(col)) return enumNameFor(col.udt_schema, col.udt_name)
  switch (col.data_type) {
    case 'uuid':
    case 'character varying':
    case 'character':
    case 'text':
    case 'date':
    case 'numeric':
    case 'bigint':
      return 'string'
    case 'boolean':
      return 'boolean'
    case 'integer':
    case 'smallint':
      return 'number'
    case 'timestamp with time zone':
      return 'Date'
    case 'jsonb':
      return 'unknown'
    case 'bytea':
      return 'Buffer'
    default:
      return 'unknown'
  }
}

function columnOptions(col) {
  const opts = [`name: '${col.column_name}'`]
  if (isEnumColumn(col)) {
    opts.push(`type: 'enum'`)
    opts.push(`enum: ${enumNameFor(col.udt_schema, col.udt_name)}`)
    opts.push(`enumName: '${col.udt_schema}.${col.udt_name}'`)
  } else {
    switch (col.data_type) {
      case 'character varying':
        opts.push(`type: 'varchar'`)
        if (col.character_maximum_length) opts.push(`length: ${col.character_maximum_length}`)
        break
      case 'character':
        opts.push(`type: 'char'`)
        if (col.character_maximum_length) opts.push(`length: ${col.character_maximum_length}`)
        break
      case 'numeric':
        opts.push(`type: 'numeric'`)
        if (col.numeric_precision) opts.push(`precision: ${col.numeric_precision}`)
        if (col.numeric_scale !== null && col.numeric_scale !== undefined) opts.push(`scale: ${col.numeric_scale}`)
        break
      case 'integer':
        opts.push(`type: 'int'`)
        break
      case 'smallint':
        opts.push(`type: 'smallint'`)
        break
      case 'bigint':
        opts.push(`type: 'bigint'`)
        break
      case 'timestamp with time zone':
        opts.push(`type: 'timestamptz'`)
        break
      case 'jsonb':
        opts.push(`type: 'jsonb'`)
        break
      case 'bytea':
        opts.push(`type: 'bytea'`)
        break
      case 'boolean':
        opts.push(`type: 'boolean'`)
        break
      case 'date':
        opts.push(`type: 'date'`)
        break
      case 'uuid':
        opts.push(`type: 'uuid'`)
        break
      case 'text':
        opts.push(`type: 'text'`)
        break
      default:
        opts.push(`type: '${col.data_type}'`)
        break
    }
  }
  if (col.is_nullable === 'YES') opts.push('nullable: true')
  return opts.join(', ')
}

function relationProp(col, refClass) {
  let base = col.column_name
  if (base.endsWith('_id')) base = base.slice(0, -3)
  else if (base.endsWith('_by')) base = base.slice(0, -3) + '_user'
  return camel(base)
}

async function main() {
  await client.connect()

  const columns = (
    await client.query(`
      SELECT c.table_schema, c.table_name, c.ordinal_position, c.column_name,
             c.data_type, c.udt_schema, c.udt_name,
             c.character_maximum_length, c.numeric_precision, c.numeric_scale,
             c.is_nullable, c.column_default, c.is_identity
      FROM information_schema.columns c
      WHERE c.table_schema NOT IN ('pg_catalog','information_schema')
      ORDER BY c.table_schema, c.table_name, c.ordinal_position
    `)
  ).rows

  const pks = (
    await client.query(`
      SELECT tc.table_schema, tc.table_name, kcu.column_name, kcu.ordinal_position
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY'
        AND tc.table_schema NOT IN ('pg_catalog','information_schema')
      ORDER BY tc.table_schema, tc.table_name, kcu.ordinal_position
    `)
  ).rows

  const fks = (
    await client.query(`
      SELECT n.nspname AS table_schema, c.relname AS table_name, a.attname AS column_name,
             rn.nspname AS ref_schema, rc.relname AS ref_table, ra.attname AS ref_column
      FROM pg_constraint con
      JOIN pg_class c ON c.oid = con.conrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_class rc ON rc.oid = con.confrelid
      JOIN pg_namespace rn ON rn.oid = rc.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = con.conkey[1]
      JOIN pg_attribute ra ON ra.attrelid = rc.oid AND ra.attnum = con.confkey[1]
      WHERE con.contype = 'f'
        AND array_length(con.conkey, 1) = 1
        AND n.nspname NOT IN ('pg_catalog','information_schema','public')
      ORDER BY n.nspname, c.relname, a.attname
    `)
  ).rows

  const enumRows = (
    await client.query(`
      SELECT n.nspname AS schema, t.typname AS type, e.enumlabel AS label, e.enumsortorder AS ord
      FROM pg_type t
      JOIN pg_enum e ON t.oid = e.enumtypid
      JOIN pg_namespace n ON n.oid = t.typnamespace
      ORDER BY n.nspname, t.typname, e.enumsortorder
    `)
  ).rows

  // ---- Enums ----
  const enumsByType = new Map()
  for (const row of enumRows) {
    const key = `${row.schema}.${row.type}`
    if (!enumsByType.has(key)) enumsByType.set(key, { schema: row.schema, type: row.type, values: [] })
    enumsByType.get(key).values.push(row.label)
  }

  const enumLines = [
    '// Generado automáticamente desde app_dev. No editar a mano.',
    '',
  ]
  for (const [, def] of [...enumsByType].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const name = enumNameFor(def.schema, def.type)
    enumLines.push(`export enum ${name} {`)
    for (const value of def.values) {
      const member = value.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
      enumLines.push(`  ${member} = '${value}',`)
    }
    enumLines.push('}')
    enumLines.push('')
  }
  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.writeFileSync(path.join(OUT_DIR, 'enums.ts'), enumLines.join('\n'))

  // ---- Group columns/PKs/FKs ----
  const tables = new Map()
  for (const col of columns) {
    if (IGNORED.has(col.table_schema)) continue
    const key = `${col.table_schema}.${col.table_name}`
    if (!tables.has(key)) {
      tables.set(key, {
        schema: col.table_schema,
        table: col.table_name,
        className: classNameFor(col.table_schema, col.table_name),
        columns: [],
        pks: [],
        fks: [],
      })
    }
    tables.get(key).columns.push(col)
  }
  for (const pk of pks) {
    const key = `${pk.table_schema}.${pk.table_name}`
    if (tables.has(key)) tables.get(key).pks.push(pk)
  }
  for (const fk of fks) {
    const key = `${fk.table_schema}.${fk.table_name}`
    if (tables.has(key)) tables.get(key).fks.push(fk)
  }

  // Resolver colisiones de nombres de clase (no esperadas, pero por seguridad)
  const classCount = new Map()
  for (const t of tables.values()) classCount.set(t.className, (classCount.get(t.className) || 0) + 1)
  for (const t of tables.values()) {
    if (classCount.get(t.className) > 1) t.className = pascal(t.schema) + t.className
  }

  const classByKey = new Map()
  for (const [key, t] of tables) classByKey.set(key, t.className)

  // ---- Entities ----
  const exportLines = ['// Generado automáticamente desde app_dev. No editar a mano.', '']
  const entityArray = []

  for (const [key, t] of [...tables].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const pkCols = new Set(t.pks.map((p) => p.column_name))
    const singlePk = t.pks.length === 1 ? t.pks[0] : null
    const usesVersion = t.columns.some((c) => c.column_name === 'version' && !pkCols.has('version'))
    const usesCreatedAt = t.columns.some((c) => c.column_name === 'created_at')
    const usesUpdatedAt = t.columns.some((c) => c.column_name === 'updated_at')
    const hasRelations = t.fks.length > 0

    const imports = new Set([
      'Column',
      'Entity',
      singlePk && t.columns.find((c) => c.column_name === singlePk.column_name)?.column_default?.includes('gen_random_uuid')
        ? 'PrimaryGeneratedColumn'
        : 'PrimaryColumn',
    ])
    if (hasRelations) {
      imports.add('JoinColumn')
      imports.add('ManyToOne')
    }
    if (usesVersion) imports.add('VersionColumn')
    if (usesCreatedAt) imports.add('CreateDateColumn')
    if (usesUpdatedAt) imports.add('UpdateDateColumn')

    const enumImports = new Set()
    const relationImports = new Map() // path -> Set class
    for (const col of t.columns) {
      if (isEnumColumn(col)) enumImports.add(enumNameFor(col.udt_schema, col.udt_name))
    }
    for (const fk of t.fks) {
      const refKey = `${fk.ref_schema}.${fk.ref_table}`
      if (refKey === key) continue
      const refClass = classByKey.get(refKey)
      if (!refClass) continue
      const importPath = `../${fk.ref_schema}/${refClass}`
      if (!relationImports.has(importPath)) relationImports.set(importPath, new Set())
      relationImports.get(importPath).add(refClass)
    }

    const lines = []
    lines.push("import {")
    for (const imp of [...imports].sort()) lines.push(`  ${imp},`)
    lines.push("} from 'typeorm'")
    for (const [importPath, classes] of [...relationImports].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      lines.push(`import { ${[...classes].sort().join(', ')} } from '${importPath}'`)
    }
    if (enumImports.size) {
      lines.push(`import { ${[...enumImports].sort().join(', ')} } from '../enums'`)
    }
    lines.push('')
    lines.push(`@Entity({ schema: '${t.schema}', name: '${t.table}' })`)
    lines.push(`export class ${t.className} {`)

    const usedProps = new Set()

    for (const col of t.columns) {
      const prop = camel(col.column_name)
      if (usedProps.has(prop)) continue
      usedProps.add(prop)
      const tsType = columnTsType(col)
      const typeSuffix = col.is_nullable === 'YES' ? ' | null' : ''
      const opts = columnOptions(col)

      if (pkCols.has(col.column_name)) {
        const isSingle = t.pks.length === 1
        if (isSingle && col.column_default && col.column_default.includes('gen_random_uuid')) {
          lines.push(`  @PrimaryGeneratedColumn('uuid')`)
        } else {
          lines.push(`  @PrimaryColumn({ ${opts} })`)
        }
      } else if (col.column_name === 'version') {
        lines.push(`  @VersionColumn({ name: 'version' })`)
      } else if (col.column_name === 'created_at') {
        lines.push(`  @CreateDateColumn({ ${opts} })`)
      } else if (col.column_name === 'updated_at') {
        lines.push(`  @UpdateDateColumn({ ${opts} })`)
      } else {
        lines.push(`  @Column({ ${opts} })`)
      }
      lines.push(`  ${prop}!: ${tsType}${typeSuffix}`)
      lines.push('')
    }

    for (const fk of t.fks) {
      const refKey = `${fk.ref_schema}.${fk.ref_table}`
      const refClass = classByKey.get(refKey)
      if (!refClass) continue
      const col = t.columns.find((c) => c.column_name === fk.column_name)
      if (!col) continue
      let prop = relationProp(col, refClass)
      let suffix = 1
      while (usedProps.has(prop)) {
        prop = relationProp(col, refClass) + (suffix === 1 ? 'Ref' : `Ref${suffix}`)
        suffix += 1
      }
      usedProps.add(prop)
      const nullable = col.is_nullable === 'YES'
      lines.push(`  @ManyToOne(() => ${refClass}${nullable ? ', { nullable: true }' : ''})`)
      lines.push(`  @JoinColumn({ name: '${fk.column_name}' })`)
      lines.push(`  ${prop}!: ${refClass}${nullable ? ' | null' : ''}`)
      lines.push('')
    }

    lines.push('}')
    lines.push('')

    const dir = path.join(OUT_DIR, t.schema)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${t.className}.ts`), lines.join('\n'))

    exportLines.push(`export { ${t.className} } from './${t.schema}/${t.className}'`)
    entityArray.push(t.className)
  }

  exportLines.push('')
  exportLines.push('import {')
  for (const name of entityArray) exportLines.push(`  ${name},`)
  exportLines.push("} from './index-internal'")
  exportLines.push('')

  // index-internal evita auto-import del propio index
  const internal = ['// Generado automáticamente. No editar a mano.', '']
  for (const [key, t] of [...tables].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    internal.push(`import { ${t.className} } from './${t.schema}/${t.className}'`)
  }
  internal.push('')
  internal.push('export const entities = [')
  for (const name of entityArray) internal.push(`  ${name},`)
  internal.push(']')
  internal.push('')
  fs.writeFileSync(path.join(OUT_DIR, 'index-internal.ts'), internal.join('\n'))

  // Re-exportar entidades + array desde index.ts
  const indexLines = ['// Generado automáticamente. No editar a mano.', '']
  for (const [key, t] of [...tables].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    indexLines.push(`export { ${t.className} } from './${t.schema}/${t.className}'`)
  }
  indexLines.push(`export { entities } from './index-internal'`)
  indexLines.push('')
  fs.writeFileSync(path.join(OUT_DIR, 'index.ts'), indexLines.join('\n'))

  console.log(`Entidades generadas: ${tables.size}`)
  console.log(`Enums generados: ${enumsByType.size}`)
  console.log(`Relaciones ManyToOne: ${fks.length}`)

  await client.end()
}

main().catch(async (error) => {
  console.error(error)
  try {
    await client.end()
  } catch {}
  process.exit(1)
})
