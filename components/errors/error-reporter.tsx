'use client'

import { useEffect } from 'react'
import { isOwnScript, reportClientError } from '@/lib/errors/client'

/** Errores de JavaScript que no atrapa ninguna pantalla de error (ERR-03) */
export function ErrorReporter() {
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      if (!isOwnScript(event.filename, window.location.origin)) return
      reportClientError(event.error instanceof Error ? event.error : { message: event.message })
    }
    const onRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason
      if (!(reason instanceof Error) || !isOwnScript(reason.stack?.match(/https?:\/\/[^\s)]+/)?.[0], window.location.origin)) return
      reportClientError(reason)
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [])
  return null
}
