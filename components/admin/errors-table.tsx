'use client'

import { useState, useTransition } from 'react'
import { Bug, Check, Undo2 } from 'lucide-react'
import { resolveErrorAction } from '@/lib/actions/error.actions'
import type { AppError } from '@/lib/data/errors'
import type { ErrorSource } from '@/lib/errors/core'
import { Spinner } from '@/components/ui/spinner'
import { LocalTime } from '@/components/ui/local-time'
import { ACTION_BUTTON } from '@/components/admin/row-actions'
import { cn } from '@/lib/utils'

const SOURCE_LABEL: Record<ErrorSource, string> = {
  server: 'Servidor',
  web: 'Navegador',
  android: 'Teléfono',
  tv: 'Tele',
  ipad: 'iPad',
}

/** Errores agrupados: abiertos primero, con veces, última vez y detalle (ERR-04, ERR-05) */
export function ErrorsTable({ errors }: { errors: AppError[] | null }) {
  if (errors === null) {
    return (
      <div className="bg-card/50 border border-border rounded-2xl p-10 text-center space-y-2" role="alert">
        <Bug className="h-8 w-8 mx-auto text-muted-foreground" />
        <p className="text-sm text-muted-foreground">No se pudieron leer los errores. ¿Ya se aplicó la migración `app_errors` en Supabase?</p>
      </div>
    )
  }
  if (errors.length === 0) {
    return (
      <div className="bg-card/50 border border-border rounded-2xl p-10 text-center space-y-2">
        <Bug className="h-8 w-8 mx-auto text-muted-foreground" />
        <p className="text-sm text-muted-foreground">Sin errores registrados. Todo en orden.</p>
      </div>
    )
  }
  return (
    <ul className="divide-y divide-border rounded-2xl border border-border bg-card/50" aria-label="Errores">
      {errors.map((e) => (
        <Row key={e.id} error={e} />
      ))}
    </ul>
  )
}

function Row({ error }: { error: AppError }) {
  const [isPending, startTransition] = useTransition()
  const [failure, setFailure] = useState<string | null>(null)
  const resolved = !!error.resolved_at

  const toggle = () =>
    startTransition(async () => {
      setFailure(null)
      try {
        const result = await resolveErrorAction({ id: error.id, resolved: !resolved })
        if (result.error) setFailure(result.error)
      } catch {
        setFailure('Error de red. Revisa tu conexión.')
      }
    })

  return (
    <li className={cn('px-4 py-3 space-y-2', resolved && 'opacity-60')} data-testid="error-row">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <span className="block font-medium break-words">{error.message}</span>
          <span className="block text-xs font-mono text-muted-foreground break-all">
            {SOURCE_LABEL[error.source]}
            {error.path && <> · {error.path}</>}
            {error.email && <> · {error.email}</>}
          </span>
          <span className="block text-xs font-mono text-muted-foreground">
            {error.count.toLocaleString('es-MX')} {error.count === 1 ? 'vez' : 'veces'} · última <LocalTime iso={error.last_seen} />
            {error.count > 1 && <> · primera <LocalTime iso={error.first_seen} /></>}
          </span>
        </div>
        <span
          className={cn(
            'inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-mono uppercase tracking-wide',
            resolved ? 'border-border text-muted-foreground' : 'border-destructive/40 text-destructive'
          )}
        >
          {resolved ? 'Resuelto' : 'Abierto'}
        </span>
        <button
          type="button"
          className={ACTION_BUTTON}
          disabled={isPending}
          aria-busy={isPending || undefined}
          aria-label={`${resolved ? 'Reabrir' : 'Marcar como resuelto'}: ${error.message.slice(0, 80)}`}
          onClick={toggle}
        >
          {isPending ? <Spinner /> : resolved ? <Undo2 className="h-3.5 w-3.5" /> : <Check className="h-3.5 w-3.5" />}
          {resolved ? 'Reabrir' : 'Resuelto'}
        </button>
      </div>
      {(error.stack || error.digest) && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Detalle técnico</summary>
          {error.digest && <p className="mt-2 font-mono text-muted-foreground">digest: {error.digest}</p>}
          {error.stack && (
            <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-background p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all">
              {error.stack}
            </pre>
          )}
        </details>
      )}
      {failure && <p className="text-sm text-destructive" role="alert">{failure}</p>}
    </li>
  )
}
