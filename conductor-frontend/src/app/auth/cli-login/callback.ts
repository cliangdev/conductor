// Must match PORT_MIN/PORT_MAX in conductor-tools/src/lib/oauth-server.ts.
const PORT_MIN = 3131
const PORT_MAX = 3199
const STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

export interface CliCallbackTarget {
  port: number
  state: string | null
}

/** Validates the untrusted `port`/`state` query params; null means the link is unusable. */
export function parseCliCallbackTarget(port: string | null, state: string | null): CliCallbackTarget | null {
  if (port === null || !/^\d{1,5}$/.test(port)) return null
  const portNumber = Number(port)
  if (portNumber < PORT_MIN || portNumber > PORT_MAX) return null
  if (state !== null && !STATE_PATTERN.test(state)) return null
  return { port: portNumber, state }
}

/** Loopback IP literal, never a name or a caller-supplied host. */
export function buildCliCallbackUrl(target: CliCallbackTarget): URL {
  const url = new URL(`http://127.0.0.1:${target.port}/oauth/callback`)
  if (target.state !== null) url.searchParams.set('state', target.state)
  return url
}
