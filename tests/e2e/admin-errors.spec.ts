import { randomBytes } from 'node:crypto'
import { test, expect, loginAs } from './fixtures'
import { adminClient, createUser, deleteUsers, type TestUser } from '../helpers/users'

// ERR-04, ERR-05: pestaña Errores del panel
let admin: TestUser
let regular: TestUser
const tag = `e2e-err-${randomBytes(3).toString('hex')}`

test.beforeAll(async () => {
  ;[admin, regular] = await Promise.all([createUser({ role: 'admin', prefix: 'e2e-err-admin' }), createUser({ prefix: 'e2e-err-user' })])
})
test.afterAll(async () => {
  await adminClient().from('app_errors').delete().like('message', `%${tag}%`)
  await deleteUsers([admin.id, regular.id])
})

async function report(message: string, times = 1) {
  const fp = randomBytes(32).toString('hex')
  for (let i = 0; i < times; i++) {
    const { error } = await adminClient().rpc('report_app_error', {
      p_fingerprint: fp,
      p_source: 'server',
      p_message: message,
      p_stack: 'Error: boom\n    at Page (app/dashboard/page.tsx:12:3)',
      p_digest: '4242',
      p_path: '/dashboard',
      p_user_id: null,
    })
    if (error) throw error
  }
}

test('ERR-04 un user que entra a /dashboard/admin/errors vuelve a /dashboard', async ({ page }) => {
  await loginAs(page, regular)
  await page.goto('/dashboard/admin/errors')
  await expect(page).toHaveURL(/\/dashboard$/)
})

test('ERR-04 / ERR-05 el admin ve el error agrupado con su detalle y lo marca resuelto', async ({ page }) => {
  const message = `Falla de prueba ${tag}`
  await report(message, 3)
  await loginAs(page, admin)
  await page.goto('/dashboard/admin/errors')

  const tabs = page.getByRole('navigation', { name: /administración/i })
  await expect(tabs.getByRole('link', { name: /Errores/ })).toHaveAttribute('aria-current', 'page')
  await expect(tabs.getByLabel(/sin resolver/)).toBeVisible()

  const row = page.getByTestId('error-row').filter({ hasText: message })
  await expect(row).toContainText('Servidor')
  await expect(row).toContainText('/dashboard')
  await expect(row).toContainText('3 veces')
  await expect(row).toContainText('Abierto')
  await row.getByText('Detalle técnico').click()
  await expect(row).toContainText('digest: 4242')
  await expect(row).toContainText('app/dashboard/page.tsx')

  await row.getByRole('button', { name: /Marcar como resuelto/ }).click()
  await expect(row).toContainText('Resuelto')
  await expect(row.getByRole('button', { name: /Reabrir/ })).toBeVisible()
})
