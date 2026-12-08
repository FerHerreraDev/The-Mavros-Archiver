import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { setWatchedAction } from '@/lib/actions/progress.actions'
import { getCatalog, getMovieDetail, getSeriesPage } from '@/lib/data/catalog'
import { resetRequest } from '../helpers/request-context'
import { adminClient, createUser, deleteUsers, randomIp, sessionCookies, type TestUser } from '../helpers/users'

// WATCHED-01..WATCHED-03: marcar como vista / no vista desde la web, con la sesión del usuario
let ana: TestUser
let beto: TestUser
const tag = Math.random().toString(36).slice(2, 8)
const ids: Record<string, string> = {}

async function as(user: TestUser | null) {
  resetRequest({ ip: randomIp(), cookies: user ? await sessionCookies(user) : undefined })
}

async function movie(key: string, fields: Record<string, unknown> = {}) {
  const { data, error } = await adminClient()
    .from('movies')
    .insert({ slug: `wat-${key}-${tag}`, title: `Vista ${key} ${tag}`, duration_seconds: 1000, hls_path: 'ladder/master.m3u8', status: 'published', ...fields })
    .select('id')
    .single()
  if (error) throw error
  ids[key] = data.id
}

const progressOf = async (user: TestUser, movieId: string) =>
  (await adminClient().from('watch_progress').select('position_seconds').eq('user_id', user.id).eq('movie_id', movieId).maybeSingle()).data

beforeAll(async () => {
  ;[ana, beto] = await Promise.all([createUser({ prefix: 'wat-ana' }), createUser({ prefix: 'wat-beto' })])
  await movie('m1')
  await movie('draft', { status: 'draft' })
  const { data: show } = await adminClient().from('series').insert({ slug: `wat-serie-${tag}`, title: `Serie vista ${tag}`, status: 'published' }).select('id').single()
  ids.show = show!.id
  await movie('e1', { series_id: ids.show, season_number: 1, episode_number: 1 })
  await movie('e2', { series_id: ids.show, season_number: 1, episode_number: 2 })
})

afterAll(async () => {
  await adminClient().from('series').delete().eq('id', ids.show)
  await adminClient().from('movies').delete().like('slug', `wat-%-${tag}`)
  await deleteUsers([ana.id, beto.id])
})

describe('marcar como vista (WATCHED-01, WATCHED-02)', () => {
  it('vista deja el progreso al final: sale de "Seguir viendo", arranca desde el principio y la tarjeta dice "Vista"', async () => {
    await adminClient().from('watch_progress').insert({ user_id: ana.id, movie_id: ids.m1, position_seconds: 400 })
    await as(ana)
    expect((await getCatalog()).continueWatching.map((c) => c.movie.id)).toContain(ids.m1)

    expect(await setWatchedAction({ movieId: ids.m1, watched: true })).toEqual({})
    expect(Number((await progressOf(ana, ids.m1))?.position_seconds)).toBe(1000)
    const catalog = await getCatalog()
    expect(catalog.continueWatching.map((c) => c.movie.id)).not.toContain(ids.m1)
    expect(catalog.recent.find((m) => m.id === ids.m1)?.watched).toBe(true)
    expect((await getMovieDetail(`wat-m1-${tag}`))?.positionSeconds).toBe(1000)

    // Otra vez: sigue vista (no se duplica)
    expect(await setWatchedAction({ movieId: ids.m1, watched: true })).toEqual({})
  })

  it('no vista borra su progreso (y solo el suyo)', async () => {
    await adminClient().from('watch_progress').upsert({ user_id: beto.id, movie_id: ids.m1, position_seconds: 300 })
    await as(ana)
    expect(await setWatchedAction({ movieId: ids.m1, watched: false })).toEqual({})
    expect(await progressOf(ana, ids.m1)).toBeNull()
    expect((await getCatalog()).recent.find((m) => m.id === ids.m1)?.watched).toBe(false)
    expect(Number((await progressOf(beto, ids.m1))?.position_seconds)).toBe(300)
    // Quitar algo que no estaba marcado no falla
    expect(await setWatchedAction({ movieId: ids.m1, watched: false })).toEqual({})
  })

  it('un episodio visto mueve "qué sigue" al siguiente; quitarlo lo regresa', async () => {
    await as(ana)
    expect((await getSeriesPage(`wat-serie-${tag}`))?.next?.episode.id).toBe(ids.e1)
    expect(await setWatchedAction({ movieId: ids.e1, watched: true })).toEqual({})
    expect((await getSeriesPage(`wat-serie-${tag}`))?.next?.episode.id).toBe(ids.e2)
    expect(await setWatchedAction({ movieId: ids.e1, watched: false })).toEqual({})
    expect((await getSeriesPage(`wat-serie-${tag}`))?.next?.episode.id).toBe(ids.e1)
  })

  it('sin sesión, un borrador, algo inexistente o datos inválidos → error y nada guardado', async () => {
    await as(null)
    expect((await setWatchedAction({ movieId: ids.m1, watched: true })).error).toMatch(/sesión/)
    await as(ana)
    expect((await setWatchedAction({ movieId: ids.draft, watched: true })).error).toMatch(/no encontrada/i)
    expect((await setWatchedAction({ movieId: crypto.randomUUID(), watched: true })).error).toMatch(/no encontrada/i)
    expect((await setWatchedAction({ movieId: 'no-es-uuid', watched: true })).error).toMatch(/inválidos/)
    expect((await setWatchedAction({ movieId: ids.m1, watched: 'sí' as never })).error).toMatch(/inválidos/)
    expect(await progressOf(ana, ids.draft)).toBeNull()
  })
})
