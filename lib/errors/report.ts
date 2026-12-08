import 'server-only'
import { createAdminClient } from '@/lib/supabase/admin'
import { cleanReport, fingerprint, type ErrorReport } from '@/lib/errors/core'

/**
 * Guarda una ocurrencia (ERR-01). Nunca lanza: reportar un error no puede causar otro.
 * Devuelve false si no se pudo guardar (base caída, migración sin aplicar…).
 */
export async function saveError(report: ErrorReport, userId: string | null = null): Promise<boolean> {
  try {
    const clean = cleanReport(report)
    const { error } = await createAdminClient().rpc('report_app_error', {
      p_fingerprint: fingerprint(clean),
      p_source: clean.source,
      p_message: clean.message,
      p_stack: clean.stack,
      p_digest: clean.digest,
      p_path: clean.path,
      p_user_id: userId,
    })
    if (error) throw new Error(error.message)
    return true
  } catch (err) {
    console.error('[ERRORES] No se pudo guardar el error:', (err as Error).message)
    return false
  }
}
