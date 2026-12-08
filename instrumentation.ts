import type { Instrumentation } from 'next'

/** Errores del servidor (páginas, Server Actions, rutas API): se guardan para el panel (ERR-02) */
export const onRequestError: Instrumentation.onRequestError = async (error, request) => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { isControlFlowError } = await import('./lib/errors/core')
  if (isControlFlowError(error)) return
  const { saveError } = await import('./lib/errors/report')
  const err = error as Error & { digest?: string }
  await saveError({ source: 'server', message: err?.message ?? String(error), stack: err?.stack, digest: err?.digest, path: request.path })
}
