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

const SECRET_DIRS = new Set(['.git', '.ssh', '.aws', '.gnupg', '.kube', '.docker', '.conductor'])
const SECRET_EXACT = new Set(['.env', '.npmrc', '.netrc', '.pypirc', '.git-credentials', 'terraform.tfvars', '.htpasswd', '.pgpass', 'secrets.yaml', 'secrets.yml', '.dockercfg'])
const SECRET_PREFIXES = ['.env.', 'id_rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa']
const SECRET_SUFFIXES = ['.env', '.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.tfstate', '.tfvars', '.p8', '.ppk', '.kdbx']

/**
 * Whether a path relative to the repo root names a credentials or secrets file (the denylist the user approved).
 * Lower-cased, so `.ENV` and `X.PEM` match. Directory names match whole segments only, and the file patterns
 * need their dot or their `.json` ending, so `environment.md`, `keyboard.md`, `monkey.md` and `secretary.md`
 * are not caught; `*secret*.json` is the one pattern that can over-match (a `secretary.json` is refused).
 */
export function looksLikeSecretsFile(relative: string): boolean {
  const segments = relative.toLowerCase().split(/[\\/]+/).filter(Boolean)
  if (segments.some((s) => SECRET_DIRS.has(s))) return true
  const name = segments[segments.length - 1] ?? ''
  if (SECRET_EXACT.has(name)) return true
  if (SECRET_PREFIXES.some((p) => name.startsWith(p))) return true
  if (SECRET_SUFFIXES.some((x) => name.endsWith(x))) return true
  if (name.endsWith('.json')) {
    return name.startsWith('credentials') || name.startsWith('service-account') || name.includes('secret')
  }
  return false
}

function secretsRefusal(relative: string): Error {
  return new Error(
    `path refused: ${relative} looks like a credentials or secrets file, so write_document will not upload it. Pass \`content\` with the text you want stored instead.`
  )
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

  // Both the path as asked and the real path (symlinks followed): a link named notes.md to .env is refused, and so is a
  // link into .ssh. Decided before any read; statSync below touches no content.
  const asked = path.relative(realRoot, candidate)
  if (looksLikeSecretsFile(asked) || looksLikeSecretsFile(path.relative(realRoot, real))) throw secretsRefusal(asked)

  const stat = fs.statSync(real)
  if (!stat.isFile()) throw refusal(label, 'it is not a regular file')
  if (stat.size > MAX_UPLOAD_BYTES) throw refusal(label, `the file is larger than ${MAX_UPLOAD_BYTES} bytes`)
  return real
}
