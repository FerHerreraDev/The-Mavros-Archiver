import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/errors/route'
import { resetRequest } from '../helpers/request-context'
import { adminClient, createUser, deleteUsers, randomIp, sessionCookies, type TestUser } from '../helpers/users'
import { saveError } from '@/lib/errors/report'
import { createClient } from '@supabase/supabase-js'
import { readLocalSupabase } from '../helpers/local-supabase'

// ERR-01..ERR-03: POST /api/errors y el guardado desde el servidor
let viewer: TestUser
const tag = `ruta-${Date.now().toString(36)}`

beforeAll(async () => {
  viewer = await createUser({ prefix: 'err-route' })
})
afterAll(async () => {
  await adminClient().from('app_errors').delete().like('message', `%${tag}%`)
  await deleteUsers([viewer.id])
})

async function post(body: unknown, opts: { as?: TestUser; ip?: string; raw?: string; bearer?: string } = {}) {
  resetRequest({ cookies: opts.as ? await sessionCookies(opts.as) : undefined })
  const ip = opts.ip ?? randomIp()
  const res = await POST(
    new NextRequest('http://localhost/api/errors', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': ip, ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}) },
      body: opts.raw ?? JSON.stringify(body),
    })
  )
  return res.status
}

const find = async (needle: string) =>
  (await adminClient().from('app_errors').select('source, message, path, user_id, count, stack').like('message', `%${needle}%`)).data ?? []

async function accessTokenFor(user: TestUser) {
  const { url, anonKey } = readLocalSupabase()
  const client = createClient(url, anonKey, { auth: { persistSession: false } })
  const { data } = await client.auth.signInWithPassword({ email: user.email, password: user.password })
  return data.session!.access_token
}

describe('POST /api/errors (ERR-03)', () => {
  it('sin sesión se guarda sin usuario; la ruta pierde la query', async () => {
    const msg = `anon ${tag}`
    expect(await post({ source: 'web', message: msg, stack: 'at x (https://app/a.js:1:1)', path: '/login?redirectTo=/x' })).toBe(204)
    expect(await find(msg)).toEqual([expect.objectContaining({ source: 'web', path: '/login', user_id: null, count: 1 })])
  })

  it('con sesión anota quién; el mismo error otra vez suma en el mismo grupo', async () => {
    const msg = `con sesión ${tag}`
    expect(await post({ source: 'web', message: msg }, { as: viewer })).toBe(204)
    expect(await post({ source: 'web', message: msg }, { as: viewer })).toBe(204)
    expect(await find(msg)).toEqual([expect.objectContaining({ user_id: viewer.id, count: 2 })])
  })

  it('un cliente no puede hacerse pasar por el servidor ni mandar basura', async () => {
    expect(await post({ source: 'server', message: `falso ${tag}` })).toBe(400)
    expect(await post({ source: 'web', message: '' })).toBe(400)
    expect(await post({ message: 'sin origen' })).toBe(400)
    expect(await post(null, { raw: '{no es json' })).toBe(400)
    expect(await post(null, { raw: JSON.stringify({ source: 'web', message: 'x'.repeat(30_000) }) })).toBe(413)
    expect(await find(`falso ${tag}`)).toEqual([])
  })

  it('más de 20 por minuto desde la misma IP → 429', async () => {
    const ip = randomIp()
    const statuses: number[] = []
    for (let i = 0; i < 21; i++) statuses.push(await post({ source: 'web', message: `ráfaga ${tag}` }, { ip }))
    expect(statuses.slice(0, 20).every((s) => s === 204)).toBe(true)
    expect(statuses[20]).toBe(429)
    expect(await post({ source: 'web', message: `otra ip ${tag}` })).toBe(204)
  })
})

describe('fallos de las apps (ERR-07, ERR-08)', () => {
  it('el teléfono y la tele mandan con Bearer: anota quién, la versión va en la ruta y el mismo fallo en otra línea es el mismo grupo', async () => {
    const msg = `java.lang.IllegalStateException: ${tag} (causa: java.io.IOException: cerrada)`
    const stack = (line: number) => `java.lang.IllegalStateException: ${tag}\n\tat com.mavros.archiver.mobile.DetailScreen.render(DetailScreen.kt:${line})\n\tat android.os.Looper.loop(Looper.java:1)`
    const bearer = await accessTokenFor(viewer)
    expect(await post({ source: 'android', message: msg, stack: stack(10), path: 'v1.3.0 (7)' }, { bearer })).toBe(204)
    expect(await post({ source: 'android', message: msg, stack: stack(12), path: 'v1.3.0 (7)' }, { bearer })).toBe(204)
    expect(await post({ source: 'tv', message: msg, stack: stack(10), path: 'v1.3.0 (7)' })).toBe(204)
    const rows = await find(msg)
    expect(rows).toHaveLength(2)
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: 'android', path: 'v1.3.0 (7)', user_id: viewer.id, count: 2 }),
        expect.objectContaining({ source: 'tv', user_id: null, count: 1 }),
      ])
    )
  })

  it('el iPad manda lo que entrega MetricKit', async () => {
    const msg = `La app se cerró: SIGTRAP · ${tag}`
    expect(await post({ source: 'ipad', message: msg, stack: 'at Mavros + 4660\nat SwiftUI + 99', path: 'v1.0.0 (1)' }, { bearer: await accessTokenFor(viewer) })).toBe(204)
    expect(await find(msg)).toEqual([expect.objectContaining({ source: 'ipad', path: 'v1.0.0 (1)', user_id: viewer.id, stack: 'at Mavros + 4660\nat SwiftUI + 99' })])
  })
})

describe('guardado desde el servidor (ERR-02)', () => {
  it('saveError guarda con origen servidor y nunca lanza', async () => {
    const msg = `servidor ${tag}`
    expect(await saveError({ source: 'server', message: msg, stack: 'Error\n    at page (app/page.tsx:1:1)', digest: '123', path: '/dashboard' })).toBe(true)
    expect(await find(msg)).toEqual([expect.objectContaining({ source: 'server', path: '/dashboard' })])
    // Un mensaje que la base rechaza no lanza: solo devuelve false
    expect(await saveError({ source: 'nevera' as never, message: `malo ${tag}` })).toBe(false)
  })
})
