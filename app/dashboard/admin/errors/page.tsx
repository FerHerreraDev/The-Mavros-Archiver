import { redirect } from 'next/navigation'
import { requireAdmin } from '@/lib/auth/guards'
import { listErrors } from '@/lib/data/errors'
import { ErrorsTable } from '@/components/admin/errors-table'

export const metadata = { title: 'Errores - The Mavros Archiver' }

export default async function AdminErrorsPage() {
  if (!(await requireAdmin())) redirect('/dashboard')
  return <ErrorsTable errors={await listErrors()} />
}
