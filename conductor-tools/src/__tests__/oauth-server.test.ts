import { describe, it, expect, afterEach } from 'vitest'
import type { Ora } from 'ora'
import * as http from 'http'
import { findAvailablePort, waitForOAuthCallback } from '../lib/oauth-server.js'
import { newLoginState, buildLoginUrl } from '../lib/login-state.js'

const spinner = { fail: () => {} } as unknown as Ora

function get(port: number, path: string, method = 'GET'): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode ?? 0))
    })
    req.on('error', reject)
    req.end()
  })
}

const base = 'apiKey=k1&projectId=p1&projectName=P&email=a%40b.c'
const cb = (extra: string) => `/oauth/callback?${base}${extra}`
const tick = () => new Promise((r) => setTimeout(r, 50))

let pending: Promise<unknown> | null = null
afterEach(async () => {
  pending?.catch(() => {})
  pending = null
})

async function start(state: string, timeoutMs = 700) {
  const port = await findAvailablePort()
  const p = waitForOAuthCallback(port, spinner, state, timeoutMs)
  pending = p
  await tick()
  return { port, p }
}

describe('oauth callback server', () => {
  it('binds 127.0.0.1 only', async () => {
    const state = newLoginState()
    const port = await findAvailablePort()
    const net = await import('net')
    const p = waitForOAuthCallback(port, spinner, state, 300)
    pending = p
    await tick()
    // A listener on 127.0.0.1 holds the port; a second bind on 127.0.0.1 must fail.
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      const s = net.createServer()
      s.once('error', (e) => resolve(e as NodeJS.ErrnoException))
      s.listen(port, '127.0.0.1', () => s.close(() => resolve(null)))
    })
    expect(err?.code).toBe('EADDRINUSE')
    const addr = await new Promise<string | null>((resolve) => {
      const s = net.createServer()
      s.once('error', () => resolve(null))
      s.listen(port, '::1', () => s.close(() => resolve('::1 free')))
    })
    expect(addr).toBe('::1 free')
    await expect(p).rejects.toThrow(/timed out/)
  })

  it('ignores a callback with no state and keeps waiting', async () => {
    const state = newLoginState()
    const { port, p } = await start(state)
    expect(await get(port, cb(''))).toBe(400)
    await expect(p).rejects.toThrow(/timed out/)
  })

  it('ignores a callback with a wrong state', async () => {
    const state = newLoginState()
    const { port, p } = await start(state)
    expect(await get(port, cb('&state=' + 'x'.repeat(state.length)))).toBe(403)
    expect(await get(port, cb('&state=short'))).toBe(403)
    await expect(p).rejects.toThrow(/timed out/)
  })

  it('accepts a callback with the right state, once', async () => {
    const state = newLoginState()
    const { port, p } = await start(state, 2000)
    expect(await get(port, cb(`&state=${state}`))).toBe(200)
    await expect(p).resolves.toEqual({ apiKey: 'k1', projectId: 'p1', projectName: 'P', email: 'a@b.c' })
    await tick()
    // Server is closed after success: a replay can't be served (refused, or 410 on a reused socket).
    const replay = await get(port, cb(`&state=${state}`)).catch(() => 'refused')
    expect([410, 'refused']).toContain(replay)
  })

  it('rejects other paths and methods', async () => {
    const state = newLoginState()
    const { port, p } = await start(state)
    expect(await get(port, `/other?${base}&state=${state}`)).toBe(404)
    expect(await get(port, cb(`&state=${state}`), 'POST')).toBe(405)
    await expect(p).rejects.toThrow(/timed out/)
  })
})

describe('login state', () => {
  it('is random, url-safe, and placed in the login URL', () => {
    const a = newLoginState()
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(newLoginState()).not.toBe(a)
    expect(buildLoginUrl('https://x.test', 3131, a)).toBe(`https://x.test/auth/cli-login?port=3131&state=${a}`)
  })
})
