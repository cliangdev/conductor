import { createRequire } from 'module'

const require = createRequire(import.meta.url)

/** This install's package version. Resolves the same from `src/lib` and `dist/lib`. */
export const CLI_VERSION: string = (require('../../package.json') as { version: string }).version
