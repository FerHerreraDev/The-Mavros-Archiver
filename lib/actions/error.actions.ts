'use server'

import { z } from 'zod'
import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/auth/guards'

export type ErrorActionResult = { success?: string; error?: string }

const Input = z.object({ id: z.uuid(), resolved: z.boolean() })

/** Panel: "Resuelto" / "Reabrir" (ERR-05). Con la sesión del admin: RLS solo le deja tocar resolved_at */
export async function resolveErrorAction(input: { id: string; resolved: boolean }): Promise<ErrorActionResult> {
  const session = await requireAdmin()
  if (!session) return { error: 'No autorizado.' }
  const parsed = Input.safeParse(input)
  if (!parsed.success) return { error: 'Datos inválidos.' }

  const { data } = await session.supabase
    .from('app_errors')
    .update({ resolved_at: parsed.data.resolved ? new Date().toISOString() : null })
    .eq('id', parsed.data.id)
    .select('id')
  if (!data?.length) return { error: 'Error no encontrado.' }
  revalidatePath('/dashboard/admin', 'layout')
  return { success: parsed.data.resolved ? 'Marcado como resuelto.' : 'Reabierto.' }
}
