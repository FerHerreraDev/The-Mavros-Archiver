import { describe, it, expect } from 'vitest'
import { cleanReport, fingerprint, isControlFlowError, normalizeMessage, topFrame } from '@/lib/errors/core'
import { isOwnScript } from '@/lib/errors/client'

// ERR-01: cómo se agrupan y limpian los errores antes de guardarlos
const stack = (file: string, line = 10, col = 5) => `TypeError: x is undefined\n    at render (${file}:${line}:${col})\n    at next (other.js:1:1)`

describe('ERR-01 agrupar errores', () => {
  it('el mismo error con otros ids, números o fechas cae en el mismo grupo', () => {
    const a = fingerprint({ source: 'server', message: 'Película 3f2b8c1e-1111-4222-8333-944455556666 no existe (intento 3)', stack: null })
    const b = fingerprint({ source: 'server', message: 'Película 0a0b0c0d-aaaa-4bbb-8ccc-dddddddddddd no existe (intento 41)', stack: null })
    expect(a).toBe(b)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(normalizeMessage('falló a las 2026-12-08T10:00:00.123Z con token abcdef0123456789abcd')).toBe('falló a las <fecha> con token <hex>')
  })

  it('distinto mensaje, distinto origen o distinto lugar del código → otro grupo', () => {
    const base = { source: 'web' as const, message: 'x is undefined', stack: stack('https://app/_next/a.js') }
    expect(fingerprint(base)).not.toBe(fingerprint({ ...base, message: 'y is undefined' }))
    expect(fingerprint(base)).not.toBe(fingerprint({ ...base, source: 'android' }))
    expect(fingerprint(base)).not.toBe(fingerprint({ ...base, stack: stack('https://app/_next/b.js') }))
  })

  it('el lugar ignora línea, columna y query del archivo (cambian entre builds)', () => {
    expect(topFrame(stack('https://app/_next/a.js?v=1', 10, 5))).toBe(topFrame(stack('https://app/_next/a.js?v=2', 99, 1)))
    expect(topFrame('Error sin stack')).toBe('')
    expect(topFrame(null)).toBe('')
  })
})

describe('ERR-01 limpiar antes de guardar', () => {
  it('recorta a los límites de la base y quita query y hash de la ruta', () => {
    const clean = cleanReport({
      source: 'web',
      message: '  ' + 'm'.repeat(1200),
      stack: 's'.repeat(9000),
      digest: 'd'.repeat(200),
      path: '/dashboard?q=secreto&token=abc#x',
    })
    expect(clean.message).toHaveLength(1000)
    expect(clean.stack).toHaveLength(8000)
    expect(clean.digest).toHaveLength(100)
    expect(clean.path).toBe('/dashboard')
  })

  it('sin mensaje queda "Error sin mensaje"; vacíos → null', () => {
    expect(cleanReport({ source: 'server', message: '   ', stack: '', path: '' })).toEqual({
      source: 'server',
      message: 'Error sin mensaje',
      stack: null,
      digest: null,
      path: null,
    })
  })
})

describe('ERR-02 / ERR-03 qué no se reporta', () => {
  it('redirect, notFound y render dinámico de Next no son fallas', () => {
    expect(isControlFlowError({ digest: 'NEXT_REDIRECT;replace;/login;307;' })).toBe(true)
    expect(isControlFlowError({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' })).toBe(true)
    expect(isControlFlowError({ digest: 'DYNAMIC_SERVER_USAGE' })).toBe(true)
    expect(isControlFlowError({ digest: '1234567890' })).toBe(false)
    expect(isControlFlowError(new Error('x'))).toBe(false)
    expect(isControlFlowError(null)).toBe(false)
  })

  it('en el navegador solo cuentan los scripts de la app, no extensiones ni otros sitios', () => {
    const origin = 'https://mavros.example'
    expect(isOwnScript('https://mavros.example/_next/static/chunks/a.js', origin)).toBe(true)
    expect(isOwnScript('chrome-extension://abc/content.js', origin)).toBe(false)
    expect(isOwnScript('https://www.youtube-nocookie.com/x.js', origin)).toBe(false)
    expect(isOwnScript('', origin)).toBe(false)
    expect(isOwnScript(undefined, origin)).toBe(false)
  })
})
