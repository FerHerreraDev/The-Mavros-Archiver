import 'server-only'
import { NextResponse, type NextRequest } from 'next/server'
import { z } from 'zod'
import { requestUser } from '@/lib/supabase/request'
import { limitWith } from '@/lib/rate-limit'
import { clientIp } from '@/lib/client-ip'
import { saveError } from '@/lib/errors/report'

const NO_STORE = { 'Cache-Control': 'no-store' }
const json = (body: unknown, status: number) => NextResponse.json(body, { status, headers: NO_STORE })

/** Lo que un error real puede pesar; más que eso es basura o abuso */
const MAX_BODY = 20_000
/** Por persona (o IP sin sesión): un bucle de errores no llena la tabla */
const PER_MINUTE = 20

// "server" solo lo reporta el propio servidor (instrumentation.ts), nunca un cliente
const Report = z.object({
  source: z.enum(['web', 'android', 'tv', 'ipad']),
  message: z.string().min(1),
  stack: z.string().nullish(),
  digest: z.string().nullish(),
  path: z.string().nullish(),
})

/**
 * POST /api/errors: el navegador y las apps reportan un error (ERR-03).
 * Con o sin sesión (un error en el login también cuenta); la sesión solo sirve para anotar quién.
 */
export async function POST(request: NextRequest) {
  const raw = await request.text()
  if (raw.length > MAX_BODY) return json({ error: 'too_large' }, 413)

  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    return json({ error: 'invalid_json' }, 400)
  }
  const report = Report.safeParse(body)
  if (!report.success) return json({ error: 'invalid_report' }, 400)

  const { user } = await requestUser(request)
  const { success } = await limitWith(`errors:${user?.id ?? clientIp(request.headers)}`, PER_MINUTE, 60)
  if (!success) return json({ error: 'rate_limited' }, 429)

  const saved = await saveError(report.data, user?.id ?? null)
  return saved ? new NextResponse(null, { status: 204, headers: NO_STORE }) : json({ error: 'server_error' }, 500)
}
