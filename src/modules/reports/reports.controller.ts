import { asyncHandler } from '../../utils/asyncHandler'
import { associationIdFrom } from '../../utils/requestContext'
import {
  parseReportInput,
  reportKeyParamSchema,
  reportQuerySchema,
  REPORT_KEYS,
  type ReportKey,
} from './reports.schema'
import { reportsService, type ReportTable } from './reports.service'

const REPORT_DESCRIPTIONS: Record<ReportKey, string> = {
  summary: 'Consolidado de tesorería, cartera, aportaciones, seguros y gobernanza.',
  'fund-statement': 'Estado financiero por fondo: saldos, cuentas contables y actividad del rango.',
  'loan-portfolio': 'Cartera de créditos, saldos, mora por antigüedad y principales deudores.',
  contributions: 'Aportaciones esperadas, cobradas y pendientes por socio y período.',
  'savings-accounts': 'Saldos separados por certificados, ahorro ordinario y fondo voluntario.',
  'profit-distributions': 'Distribuciones de rendimientos y asignaciones por socio.',
  receipts: 'Comprobantes secuenciales con medio de pago, capital, interés y penalidad.',
  insurance: 'Coberturas, primas, reclamos y liquidaciones del seguro.',
  governance: 'Reuniones, asistencia, justificaciones y multas de gobernanza.',
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)

  // Previene inyección de fórmulas al abrir el CSV en una hoja de cálculo.
  if (/^[=+\-@]/.test(text)) {
    text = `'${text}`
  }

  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`
  }

  return text
}

function toCsv(table: ReportTable): string {
  const header = table.columns.map((column) => csvCell(column.label)).join(',')
  const rows = table.rows.map((row) =>
    table.columns.map((column) => csvCell(row[column.key])).join(','),
  )

  return [header, ...rows].join('\r\n')
}

export const reportsController = {
  catalog: asyncHandler(async (req, res) => {
    res.status(200).json({
      data: REPORT_KEYS.map((key) => ({
        key,
        description: REPORT_DESCRIPTIONS[key],
      })),
      traceId: req.traceId,
    })
  }),

  get: asyncHandler(async (req, res) => {
    const key = parseReportInput(reportKeyParamSchema, req.params.reportKey)
    const query = parseReportInput(reportQuerySchema, req.query)
    const report = await reportsService.build(associationIdFrom(req), key, query)

    if (query.format === 'csv') {
      const filename = `asocia-${key}-${report.range.from}_${report.range.to}.csv`

      res
        .status(200)
        .type('text/csv; charset=utf-8')
        .setHeader('Content-Disposition', `attachment; filename="${filename}"`)
        .send(`\uFEFF${toCsv(report.table)}`)

      return
    }

    res.status(200).json({
      data: report.data,
      meta: {
        reportKey: report.key,
        generatedAt: report.generatedAt,
        range: report.range,
        organization: report.organization,
      },
      table: report.table,
      traceId: req.traceId,
    })
  }),
}
