import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { randomBytes } from 'node:crypto'
import { adminClient, anonClient, createUser, deleteUsers, signedInClient, type TestUser } from '../helpers/users'

// ERR-01, ERR-05, ERR-06: quién reporta, quién lee y quién marca resuelto
let viewer: TestUser
let boss: TestUser
let asViewer: SupabaseClient
let asBoss: SupabaseClient
const prints: string[] = []

beforeAll(async () => {
  ;[viewer, boss] = await Promise.all([createUser({ prefix: 'err-viewer' }), createUser({ role: 'admin', prefix: 'err-boss' })])
  ;[asViewer, asBoss] = await Promise.all([signedInClient(viewer), signedInClient(boss)])
})
afterAll(async () => {
  if (prints.length) await adminClient().from('app_errors').delete().in('fingerprint', prints)
  await deleteUsers([viewer.id, boss.id])
})

function newPrint() {
  const fp = randomBytes(32).toString('hex')
  prints.push(fp)
  return fp
}

const args = (fp: string, message = 'Prueba de error', userId: string | null = null) => ({
  p_fingerprint: fp,
  p_source: 'server',
  p_message: message,
  p_stack: 'at algo (archivo.js)',
  p_digest: null,
  p_path: '/dashboard',
  p_user_id: userId,
})

const row = async (fp: string) =>
  (await adminClient().from('app_errors').select('id, count, message, resolved_at, user_id, first_seen, last_seen').eq('fingerprint', fp).single()).data!

describe('reportar (ERR-01)', () => {
  it('la primera vez crea el grupo; las siguientes suman y actualizan la última vez', async () => {
    const fp = newPrint()
    expect((await adminClient().rpc('report_app_error', args(fp, 'primero', viewer.id))).error).toBeNull()
    const first = await row(fp)
    expect(first).toMatchObject({ count: 1, message: 'primero', resolved_at: null, user_id: viewer.id })

    await adminClient().rpc('report_app_error', args(fp, 'segundo'))
    await adminClient().rpc('report_app_error', args(fp, 'tercero'))
    const after = await row(fp)
    expect(after).toMatchObject({ count: 3, message: 'tercero', user_id: viewer.id })
    expect(Date.parse(after.last_seen)).toBeGreaterThanOrEqual(Date.parse(first.last_seen))
    expect(after.first_seen).toBe(first.first_seen)
  })

  it('si vuelve a pasar después de resuelto, se reabre solo', async () => {
    const fp = newPrint()
    await adminClient().rpc('report_app_error', args(fp))
    const { id } = await row(fp)
    await asBoss.from('app_errors').update({ resolved_at: new Date().toISOString() }).eq('id', id)
    expect((await row(fp)).resolved_at).not.toBeNull()
    await adminClient().rpc('report_app_error', args(fp))
    expect(await row(fp)).toMatchObject({ resolved_at: null, count: 2 })
  })

  it('la base rechaza datos fuera de forma', async () => {
    expect((await adminClient().rpc('report_app_error', args('no-es-huella'))).error).not.toBeNull()
    expect((await adminClient().rpc('report_app_error', { ...args(newPrint()), p_source: 'nevera' })).error).not.toBeNull()
    expect((await adminClient().rpc('report_app_error', { ...args(newPrint()), p_message: '' })).error).not.toBeNull()
  })
})

describe('permisos (ERR-06)', () => {
  it('ni anónimos ni usuarios ni admins pueden reportar desde el cliente', async () => {
    for (const client of [anonClient(), asViewer, asBoss]) {
      expect((await client.rpc('report_app_error', args(newPrint()))).error).not.toBeNull()
      expect((await client.from('app_errors').insert({ fingerprint: newPrint(), source: 'web', message: 'x' })).error).not.toBeNull()
    }
  })

  it('solo un admin los lee', async () => {
    const fp = newPrint()
    await adminClient().rpc('report_app_error', args(fp))
    const { id } = await row(fp)
    expect((await anonClient().from('app_errors').select('id').eq('id', id)).data ?? []).toEqual([])
    expect((await asViewer.from('app_errors').select('id').eq('id', id)).data).toEqual([])
    expect((await asBoss.from('app_errors').select('id').eq('id', id)).data).toEqual([{ id }])
  })

  it('un admin solo cambia resolved_at; un usuario nada; nadie borra', async () => {
    const fp = newPrint()
    await adminClient().rpc('report_app_error', args(fp, 'original'))
    const { id } = await row(fp)

    expect((await asViewer.from('app_errors').update({ resolved_at: new Date().toISOString() }).eq('id', id).select('id')).data ?? []).toEqual([])
    expect((await asBoss.from('app_errors').update({ message: 'cambiado' }).eq('id', id)).error).not.toBeNull()
    expect((await asBoss.from('app_errors').update({ count: 99 }).eq('id', id)).error).not.toBeNull()
    expect((await asBoss.from('app_errors').update({ resolved_at: new Date().toISOString() }).eq('id', id).select('id')).data).toEqual([{ id }])
    await asBoss.from('app_errors').delete().eq('id', id)
    await asViewer.from('app_errors').delete().eq('id', id)
    expect(await row(fp)).toMatchObject({ message: 'original', count: 1 })
  })
})
