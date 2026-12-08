// Errores de la app (ERR-01..ERR-06): reglas puras, compartidas por el servidor, la ruta y las pruebas
import { createHash } from 'node:crypto'

export const ERROR_SOURCES = ['server', 'web', 'android', 'tv', 'ipad'] as const
export type ErrorSource = (typeof ERROR_SOURCES)[number]

export const LIMITS = { message: 1000, stack: 8000, digest: 100, path: 500 } as const

export type ErrorReport = {
  source: ErrorSource
  message: string
  stack?: string | null
  digest?: string | null
  path?: string | null
}

const cut = (value: string | null | undefined, max: number) => {
  const v = value?.trim()
  return v ? v.slice(0, max) : null
}

export type CleanReport = { source: ErrorSource; message: string; stack: string | null; digest: string | null; path: string | null }

/** Recorta a lo que acepta la base y quita la query de la ruta (puede traer búsquedas o tokens) */
export function cleanReport(report: ErrorReport): CleanReport {
  return {
    source: report.source,
    message: cut(report.message, LIMITS.message) || 'Error sin mensaje',
    stack: cut(report.stack, LIMITS.stack),
    digest: cut(report.digest, LIMITS.digest),
    path: cut(report.path?.split(/[?#]/)[0], LIMITS.path),
  }
}

/**
 * Mismo error = mismo grupo aunque cambien ids, números o la hora:
 * se cambian por marcadores antes de calcular la huella.
 */
export function normalizeMessage(message: string): string {
  return message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z?\b/g, '<fecha>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<hex>')
    .replace(/\d+/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Primera línea del stack que apunta a código (sin el mensaje ni columnas, que cambian entre builds) */
export function topFrame(stack: string | null | undefined): string {
  const line = stack?.split('\n').map((l) => l.trim()).find((l) => l.startsWith('at '))
  return line ? line.replace(/:\d+(:\d+)?\)?$/, '').replace(/\?[^ )]*/, '') : ''
}

/** Huella del grupo: origen + mensaje normalizado + primer frame (SHA-256 en hex) */
export function fingerprint(report: Pick<ErrorReport, 'source' | 'message' | 'stack'>): string {
  return createHash('sha256')
    .update(`${report.source}\n${normalizeMessage(report.message)}\n${topFrame(report.stack)}`)
    .digest('hex')
}

/**
 * Errores que Next usa para controlar el flujo (redirect, notFound, render dinámico):
 * no son fallas y no se reportan.
 */
export function isControlFlowError(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest
  return typeof digest === 'string' && /^(NEXT_|BAILOUT_TO_CLIENT_SIDE_RENDERING|DYNAMIC_SERVER_USAGE)/.test(digest)
}
