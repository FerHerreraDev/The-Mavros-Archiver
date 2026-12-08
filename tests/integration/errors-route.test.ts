import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/errors/route'
import { resetRequest } from '../helpers/request-context'
import { adminClient, createUser, deleteUsers, randomIp, sessionCookies, type TestUser } from '../helpers/users'
import { saveError } from '@/lib/errors/report'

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

async function post(body: unknown, opts: { as?: TestUser; ip?: string; raw?: string } = {}) {
  resetRequest({ cookies: opts.as ? await sessionCookies(opts.as) : undefined })
  const ip = opts.ip ?? randomIp()
  const res = await POST(
    new NextRequest('http://localhost/api/errors', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': ip },
      body: opts.raw ?? JSON.stringify(body),
    })
  )
  return res.status
}

const find = async (needle: string) =>
  (await adminClient().from('app_errors').select('source, message, path, user_id, count, stack').like('message', `%${needle}%`)).data ?? []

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

describe('guardado desde el servidor (ERR-02)', () => {
  it('saveError guarda con origen servidor y nunca lanza', async () => {
    const msg = `servidor ${tag}`
    expect(await saveError({ source: 'server', message: msg, stack: 'Error\n    at page (app/page.tsx:1:1)', digest: '123', path: '/dashboard' })).toBe(true)
    expect(await find(msg)).toEqual([expect.objectContaining({ source: 'server', path: '/dashboard' })])
    // Un mensaje que la base rechaza no lanza: solo devuelve false
    expect(await saveError({ source: 'nevera' as never, message: `malo ${tag}` })).toBe(false)
  })
})
