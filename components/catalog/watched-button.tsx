'use client'

import { useOptimistic, useState, useTransition } from 'react'
import { Check, Eye } from 'lucide-react'
import { setWatchedAction } from '@/lib/actions/progress.actions'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

type Props = {
  movieId: string
  watched: boolean
  /** Para el lector de pantalla: qué se marca ("Interstellar", "T1:E2 Piloto") */
  title: string
  /** Solo el ícono (en la lista de episodios) */
  compact?: boolean
  /** Un episodio es "visto"; una película, "vista" */
  episode?: boolean
}

/** "Marcar como vista" / "Vista" (WATCHED-01, WATCHED-02) */
export function WatchedButton({ movieId, watched, title, compact = false, episode = false }: Props) {
  const seen = episode ? 'visto' : 'vista'
  // Se ve el cambio al instante; al terminar manda lo que diga el servidor (si falló, regresa solo)
  const [current, setCurrent] = useOptimistic(watched)
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()
  const label = current ? `Marcar ${title} como no ${seen}` : `Marcar ${title} como ${seen}`

  const toggle = () => {
    const next = !current
    setError(null)
    startTransition(async () => {
      setCurrent(next)
      try {
        const result = await setWatchedAction({ movieId, watched: next })
        if (result.error) setError(result.error)
      } catch {
        setError('Error de red. Revisa tu conexión.')
      }
    })
  }

  const icon = isPending ? <Spinner className="h-4 w-4" /> : current ? <Check className="h-4 w-4 text-accent" /> : <Eye className="h-4 w-4" />

  return (
    <span className={cn('inline-flex flex-col', compact ? 'items-center' : 'items-start')}>
      <button
        type="button"
        onClick={toggle}
        disabled={isPending}
        aria-pressed={current}
        aria-label={label}
        title={compact ? (current ? (episode ? 'Visto' : 'Vista') : `Marcar como ${seen}`) : undefined}
        className={cn(
          'inline-flex items-center justify-center gap-2 border text-sm font-medium transition-colors disabled:opacity-70',
          compact ? 'h-10 w-10 rounded-full' : 'rounded-full px-5 py-2.5',
          current ? 'border-accent/60 bg-accent/10 text-foreground' : 'border-border text-foreground hover:bg-card'
        )}
      >
        {icon}
        {!compact && (current ? (episode ? 'Visto' : 'Vista') : `Marcar como ${seen}`)}
      </button>
      {error && (
        <span role="alert" className="mt-1 text-xs text-destructive">
          {error}
        </span>
      )}
    </span>
  )
}
