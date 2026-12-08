import { test, expect, loginAs } from './fixtures'
import { adminClient, createUser, deleteUsers, type TestUser } from '../helpers/users'

// WATCHED-01..WATCHED-03: marcar como vista desde el detalle y los episodios; la tarjeta lo dice
const tag = Math.random().toString(36).slice(2, 8)
let viewer: TestUser
let seriesId: string
const movieSlug = `e2e-wat-${tag}`
const seriesSlug = `e2e-wat-serie-${tag}`
const title = `Para marcar ${tag}`

test.beforeAll(async () => {
  viewer = await createUser({ prefix: 'e2e-watched' })
  const { data: m } = await adminClient()
    .from('movies')
    .insert({ slug: movieSlug, title, duration_seconds: 1200, release_year: 2024, hls_path: 'sample/master.m3u8', status: 'published' })
    .select('id')
    .single()
  // A medias: está en "Seguir viendo"
  await adminClient().from('watch_progress').insert({ user_id: viewer.id, movie_id: m!.id, position_seconds: 300 })

  const { data: s } = await adminClient().from('series').insert({ slug: seriesSlug, title: `Serie marcar ${tag}`, status: 'published' }).select('id').single()
  seriesId = s!.id
  const ep = (n: number) => ({
    slug: `${seriesSlug}-e${n}`,
    title: `Capítulo ${n}`,
    duration_seconds: 1500,
    hls_path: 'sample/master.m3u8',
    status: 'published',
    series_id: seriesId,
    season_number: 1,
    episode_number: n,
  })
  await adminClient().from('movies').insert([ep(1), ep(2)])
})

test.afterAll(async () => {
  await adminClient().from('series').delete().eq('id', seriesId)
  await adminClient().from('movies').delete().like('slug', `e2e-wat-%${tag}%`)
  await deleteUsers([viewer.id])
})

test('WATCHED-01 / WATCHED-03 marcar una película como vista y quitarlo; la tarjeta dice "Vista"', async ({ page }) => {
  await loginAs(page, viewer)
  await expect(page.getByRole('region', { name: 'Seguir viendo' }).getByRole('link', { name: `Ver ${title}` })).toBeVisible()

  await page.goto(`/dashboard/movie/${movieSlug}`)
  await expect(page.getByRole('link', { name: /continuar desde 5:00/i })).toBeVisible()
  const mark = page.getByRole('button', { name: `Marcar ${title} como vista` })
  await expect(mark).toHaveAttribute('aria-pressed', 'false')
  await mark.click()
  const unmark = page.getByRole('button', { name: `Marcar ${title} como no vista` })
  await expect(unmark).toHaveAttribute('aria-pressed', 'true')
  // Se ve al instante; se habilita otra vez cuando el servidor ya lo guardó
  await expect(unmark).toBeEnabled()
  await expect(unmark).toContainText('Vista')
  // Vista: arranca desde el principio y ya no hay barra de progreso
  await expect(page.getByRole('link', { name: 'Reproducir', exact: true })).toBeVisible()
  await expect(page.getByRole('progressbar', { name: 'Progreso' })).toHaveCount(0)

  // Sobrevive a recargar (se guardó en el servidor)
  await page.reload()
  await expect(page.getByRole('button', { name: `Marcar ${title} como no vista` })).toHaveAttribute('aria-pressed', 'true')

  await page.goto('/dashboard')
  await expect(page.getByRole('region', { name: 'Seguir viendo' })).toHaveCount(0)
  const card = page.getByRole('region', { name: 'Recién agregadas' }).getByRole('link', { name: `Ver ${title} (vista)` })
  await expect(card.getByTestId('watched-badge')).toBeVisible()

  await page.goto(`/dashboard/movie/${movieSlug}`)
  await page.getByRole('button', { name: `Marcar ${title} como no vista` }).click()
  const markAgain = page.getByRole('button', { name: `Marcar ${title} como vista` })
  await expect(markAgain).toHaveAttribute('aria-pressed', 'false')
  await expect(markAgain).toBeEnabled()
  await page.goto('/dashboard')
  await expect(page.getByRole('region', { name: 'Recién agregadas' }).getByRole('link', { name: `Ver ${title}`, exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: `Ver ${title} (vista)` })).toHaveCount(0)
})

test('WATCHED-02 marcar un episodio como visto pasa "qué sigue" al siguiente', async ({ page }) => {
  await loginAs(page, viewer)
  await page.goto(`/dashboard/series/${seriesSlug}`)
  await expect(page.getByRole('link', { name: 'Reproducir T1:E1' })).toBeVisible()

  await page.getByRole('button', { name: 'Marcar T1:E1 Capítulo 1 como visto' }).click()
  await expect(page.getByRole('button', { name: 'Marcar T1:E1 Capítulo 1 como no visto' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'Marcar T1:E1 Capítulo 1 como no visto' })).toBeEnabled()
  await expect(page.getByRole('link', { name: 'Reproducir T1:E2' })).toBeVisible()

  await page.getByRole('button', { name: 'Marcar T1:E1 Capítulo 1 como no visto' }).click()
  await expect(page.getByRole('link', { name: 'Reproducir T1:E1' })).toBeVisible()
})
