import { createRequire } from 'module'

const require = createRequire(import.meta.url)

/** This install's package version. Resolves the same from `src/lib` and `dist/lib`. */
export const CLI_VERSION: string = (require('../../package.json') as { version: string }).version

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
