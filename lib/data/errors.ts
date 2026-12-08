import 'server-only'
import { createClient } from '@/lib/supabase/server'
import type { ErrorSource } from '@/lib/errors/core'

export type AppError = {
  id: string
  source: ErrorSource
  message: string
  stack: string | null
  digest: string | null
  path: string | null
  count: number
  first_seen: string
  last_seen: string
  resolved_at: string | null
  email: string | null
}

const FIELDS = 'id, source, message, stack, digest, path, user_id, count, first_seen, last_seen, resolved_at'

/**
 * Panel (ERR-04): primero los abiertos y luego los resueltos, cada grupo del más reciente al más viejo.
 * RLS: solo un admin los ve. null = la tabla no existe todavía (migración sin aplicar).
 */
export async function listErrors(): Promise<AppError[] | null> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('app_errors')
    .select(FIELDS)
    .order('resolved_at', { ascending: false, nullsFirst: true })
    .order('last_seen', { ascending: false })
    .limit(200)
  if (error) {
    console.error('[ERRORES] No se pudieron leer:', error.message)
    return null
  }
  const rows = (data ?? []) as (Omit<AppError, 'email'> & { user_id: string | null })[]
  const ids = [...new Set(rows.map((r) => r.user_id).filter((id): id is string => !!id))]
  const { data: profiles } = ids.length ? await supabase.from('profiles').select('id, email').in('id', ids) : { data: [] }
  const emails = new Map((profiles ?? []).map((p) => [p.id as string, p.email as string | null]))
  const open = rows.filter((r) => !r.resolved_at)
  const closed = rows.filter((r) => r.resolved_at)
  return [...open, ...closed].map(({ user_id, ...r }) => ({ ...r, email: user_id ? emails.get(user_id) ?? null : null }))
}

/** Cuántos siguen abiertos (pestaña del panel). Si la tabla no existe, 0: nunca tumba el panel */
export async function openErrorCount(): Promise<number> {
  const supabase = await createClient()
  const { count, error } = await supabase.from('app_errors').select('id', { count: 'exact', head: true }).is('resolved_at', null)
  return error ? 0 : count ?? 0
}
