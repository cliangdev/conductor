import { createRequire } from 'module'

const require = createRequire(import.meta.url)

/** This install's package version. Resolves the same from `src/lib` and `dist/lib`. */
export const CLI_VERSION: string = (require('../../package.json') as { version: string }).version

/**
 * Sent as `X-Conductor-Client` on every request that can write a document. The server holds a client that
 * identifies itself to the base-hash rule on overwrites; one that does not (0.69 and older) is let through with
 * a deprecation warning during the transition.
 */
export const CLIENT_HEADER_NAME = 'X-Conductor-Client'
export const CLIENT_HEADER_VALUE = `cli/${CLI_VERSION}`

/**
 * Orders two `major.minor.patch` versions (a pre-release or build suffix is ignored): negative when `a` is
 * older, positive when newer, 0 when equal, null when either is not a version.
 */
export function compareVersions(a: string, b: string): number | null {
  const parse = (v: string): number[] | null => {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim())
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
  }
  const pa = parse(a)
  const pb = parse(b)
  if (!pa || !pb) return null
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i]
  return 0
}
