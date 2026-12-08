'use server'

import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'

export type WatchedActionResult = { error?: string }

const Input = z.object({ movieId: z.uuid(), watched: z.boolean() })

/**
 * Marcar como vista / no vista (WATCHED-01, WATCHED-02), con la sesión del usuario (RLS de PRG-03/PRG-04).
 * Vista = su progreso queda al final (terminada, como al verla completa); no vista = se borra su progreso.
 * Así "Seguir viendo", "qué sigue" de una serie y desde dónde arrancar dan lo mismo en web y apps.
 */
export async function setWatchedAction(input: { movieId: string; watched: boolean }): Promise<WatchedActionResult> {
  const parsed = Input.safeParse(input)
  if (!parsed.success) return { error: 'Datos inválidos.' }
  const { movieId, watched } = parsed.data

  const supabase = await createClient()
  const { data: auth } = await supabase.auth.getUser()
  if (!auth.user) return { error: 'Tu sesión expiró.' }

  if (watched) {
    // Solo una película o episodio que puede ver (RLS de movies): si no, "no encontrada"
    const { data: movie } = await supabase.from('movies').select('duration_seconds').eq('id', movieId).maybeSingle()
    if (!movie) return { error: 'No encontrada.' }
    const { error } = await supabase
      .from('watch_progress')
      .upsert({ movie_id: movieId, position_seconds: movie.duration_seconds }, { onConflict: 'user_id,movie_id' })
    if (error) return { error: 'No se pudo marcar como vista.' }
  } else {
    const { error } = await supabase.from('watch_progress').delete().eq('movie_id', movieId)
    if (error) return { error: 'No se pudo quitar.' }
  }
  revalidatePath('/dashboard', 'layout')
  return {}
}
