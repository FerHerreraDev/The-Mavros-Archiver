import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readLocalSupabase } from '../helpers/local-supabase'
import { adminClient } from '../helpers/users'

// OPS-09: scripts/db-backup.sh contra el Supabase LOCAL (nunca producción)
const root = process.cwd()
const passphrase = 'frase de prueba OPS-09'
const slug = `test-respaldo-${Date.now().toString(36)}`
let dir: string
let file: string

function open(phrase: string, into: string) {
  return execFileSync(path.join(root, 'scripts/db-restore.sh'), [file, into], {
    env: { ...process.env, BACKUP_PASSPHRASE: phrase },
    stdio: 'pipe',
  })
}

beforeAll(async () => {
  const { error } = await adminClient()
    .from('movies')
    .insert({ slug, title: 'Respaldo', duration_seconds: 60, hls_path: `movies/${slug}/master.m3u8` })
  if (error) throw error

  dir = mkdtempSync(path.join(tmpdir(), 'mavros-respaldo-'))
  const out = execFileSync(path.join(root, 'scripts/db-backup.sh'), [path.join(dir, 'out')], {
    env: {
      ...process.env,
      SUPABASE_DB_URL: readLocalSupabase().dbUrl,
      BACKUP_PASSPHRASE: passphrase,
      SUPABASE_BIN: path.join(root, 'node_modules/.bin/supabase'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  file = out.toString().trim().split('\n').pop()!
}, 180_000)

afterAll(async () => {
  await adminClient().from('movies').delete().eq('slug', slug)
  if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('OPS-09 respaldo cifrado de la base', () => {
  it('deja un solo archivo, cifrado: sin la frase no se lee nada', () => {
    expect(readdirSync(path.join(dir, 'out'))).toEqual([path.basename(file)])
    expect(path.basename(file)).toMatch(/^mavros-db-\d{4}-\d{2}-\d{2}T\d{4}Z\.tar\.gz\.enc$/)
    const raw = readFileSync(file)
    expect(raw.includes('COPY')).toBe(false)
    expect(raw.includes(slug)).toBe(false)
  })

  it('con otra frase no se abre', () => {
    expect(() => open('otra frase', path.join(dir, 'mal'))).toThrow()
  })

  it('con la frase trae usuarios, perfiles y la película recién creada', () => {
    const into = path.join(dir, 'abierto')
    open(passphrase, into)
    expect(readdirSync(into).sort()).toEqual(['data.sql', 'roles.sql', 'schema.sql'])

    const data = readFileSync(path.join(into, 'data.sql'), 'utf8')
    for (const table of ['"auth"."users"', '"auth"."identities"', '"public"."profiles"', '"public"."movies"', '"storage"."objects"']) {
      expect(data).toMatch(new RegExp(`^COPY ${table.replace(/\./g, '\\.')}`, 'm'))
    }
    expect(data).toContain(slug)
    // Tablas internas de Storage que postgres no puede escribir al restaurar (OPS-10)
    expect(data).not.toMatch(/^COPY "storage"\."buckets_vectors"/m)
  })
})
