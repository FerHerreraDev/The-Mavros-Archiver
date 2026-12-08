// Reporte desde el navegador (ERR-03). Sin dependencias de servidor: se usa en componentes de cliente.

/** Por carga de página: un bucle de errores manda pocos reportes, no cientos */
const MAX_PER_PAGE = 5
const sent = new Set<string>()

export type ClientError = { message?: string; stack?: string; digest?: string; name?: string }

export function reportClientError(error: ClientError | null | undefined): void {
  if (typeof window === 'undefined' || !error) return
  // Con digest es un error del servidor: instrumentation.ts ya lo guardó completo
  if (error.digest) return
  // Cancelar una carga (cambiar de página, cerrar el video) no es una falla
  if (error.name === 'AbortError') return
  const message = (error.message || 'Error sin mensaje').slice(0, 1000)
  const key = `${message}|${error.stack?.split('\n')[1] ?? ''}`
  if (sent.has(key) || sent.size >= MAX_PER_PAGE) return
  sent.add(key)

  try {
    void fetch('/api/errors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'web', message, stack: error.stack?.slice(0, 8000) ?? null, path: window.location.pathname }),
      keepalive: true,
    }).catch(() => {})
  } catch {
    // Reportar nunca puede romper la página
  }
}

/** Solo errores de NUESTRO código: extensiones del navegador y scripts de otros sitios no cuentan */
export function isOwnScript(filename: string | undefined, origin: string): boolean {
  return !!filename && filename.startsWith(origin)
}
