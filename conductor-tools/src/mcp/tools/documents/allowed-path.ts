import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { Config } from '../../config.js'
import { getAssetSrcDir } from '../../../lib/plugin-assets.js'

// shortcut: no document-size limit is known to the CLI; 10 MB mirrors the backend's multipart file limit — replace with the real document limit when the backend exposes one.
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024

/** The one directory a `path` upload may read from: the linked repo, or — only with no linked repo — the installed assets. */
export function allowedRoot(config: Config): { root: string; label: string } {
  const linked = config.projects?.[config.projectId]?.localPath ?? config.localPath
  if (linked) return { root: linked, label: 'the linked repo' }
  return { root: getAssetSrcDir(), label: 'the installed Conductor assets (no repo is linked)' }
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}

function refusal(label: string, why: string): Error {
  return new Error(`path refused: ${why}. write_document can only upload a regular file inside ${label}; pass \`content\` instead for anything else.`)
}

/**
 * Resolves `requested` to a real file inside the allowed root, or throws — without reading the file.
 * Decides on real paths (every symlink followed) with a path-segment-aware comparison.
 */
export function resolveAllowedFile(requested: string, config: Config): string {
  const { root, label } = allowedRoot(config)
  let realRoot: string
  try {
    realRoot = fs.realpathSync(root)
  } catch {
    throw refusal(label, 'the allowed directory does not exist')
  }

  const expanded = requested === '~' || requested.startsWith('~/') ? path.join(os.homedir(), requested.slice(1)) : requested
  const candidate = path.resolve(realRoot, expanded)

  if (!isInside(realRoot, candidate)) throw refusal(label, 'the path is outside the allowed directory')

  let real: string
  try {
    real = fs.realpathSync(candidate)
  } catch {
    throw refusal(label, 'the file does not exist')
  }
  if (!isInside(realRoot, real)) throw refusal(label, 'the path leads outside the allowed directory')

  const stat = fs.statSync(real)
  if (!stat.isFile()) throw refusal(label, 'it is not a regular file')
  if (stat.size > MAX_UPLOAD_BYTES) throw refusal(label, `the file is larger than ${MAX_UPLOAD_BYTES} bytes`)
  return real
}
