/** The name rule for a document the web app creates or renames (shared by New document and Rename). */

export const ALLOWED_NAMES_TEXT =
  'Use a name ending in .md or .html, up to 255 bytes, without / \\ .. or control characters.'

/** The short hint under the Filename field; ALLOWED_NAMES_TEXT, with the detail, is the error after a rule is broken. */
export const NEW_NAME_HINT = "Use a name ending in .md or .html. It can't contain / or \\."

/** The hint for Rename, which keeps the document's extension (see renameNameProblem). */
export function renameNameHint(current: string): string {
  const kept = extensionOf(current)
  const keep = kept ? `Keep the ${kept} extension.` : 'Keep the name without an extension.'
  return `${keep} It can't contain / or \\.`
}

export const NAME_TAKEN_TEXT = 'That name is taken'

const MAX_NAME_BYTES = 255

// Path separators, C0 and C1 controls, soft hyphen, zero-width and directional marks, line and paragraph separators,
// bidi embeddings/overrides, word joiner, bidi isolates and the byte-order mark:
// characters that are invisible or reorder text, so a name could look like another.
const HIDDEN_OR_SEPARATOR = /[/\\\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff]/

/** A message for why `name` cannot be a document name, or null when it can. */
export function documentNameProblem(name: string): string | null {
  if (!name) return ALLOWED_NAMES_TEXT
  if (!/\.(md|html)$/.test(name) || name === '.md' || name === '.html') return ALLOWED_NAMES_TEXT
  if (HIDDEN_OR_SEPARATOR.test(name) || name.includes('..')) return ALLOWED_NAMES_TEXT
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return ALLOWED_NAMES_TEXT
  return null
}

/** Names Conductor commands (PRD, breakdown, implement) look up by filename. */
const COMMAND_NAMES = ['prd.html', 'prd.md', 'test-plan.md']

export const COMMAND_NAME_WARNING =
  'Conductor commands (PRD, breakdown, implement) look for this name. If you rename it, they may not find the document.'

/** True when a Conductor command looks for a document by this exact name. */
export function isCommandName(filename: string): boolean {
  return COMMAND_NAMES.includes(filename)
}

const SEPARATOR = /[/\\]/
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff]/

/** The lower-cased text from the last dot, or "" when the name has no dot. */
const extensionOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '')
const isHtml = (ext: string) => ext === '.html' || ext === '.htm'

/**
 * Why `next` cannot replace `current` on rename, or null. The same rule, order and messages as the server's
 * DocumentFilenameRules.java (both are tested against conductor-backend/src/test/resources/rename-name-rules.json).
 * Unlike create, any extension is fine so long as it stays the same: .html and .htm count as one.
 */
export function renameNameProblem(current: string, next: string): string | null {
  if (!next) return 'Enter a name.'
  if (SEPARATOR.test(next)) return "Names can't contain / or \\."
  if (next.includes('..')) return "Names can't contain ..."
  if (HIDDEN.test(next)) return "Names can't contain control or hidden characters."
  if (/^[\s\p{Z}]|[\s\p{Z}]$/u.test(next)) return "Names can't start or end with a space."
  if (new TextEncoder().encode(next).length > MAX_NAME_BYTES) return `Names can be up to ${MAX_NAME_BYTES} bytes.`
  const kept = extensionOf(current)
  const now = extensionOf(next)
  if (kept !== now && !(isHtml(kept) && isHtml(now))) {
    return kept ? `Keep the ${kept} extension.` : 'Keep the name without an extension.'
  }
  if (next === now) return `Enter a name before the ${kept} extension.`
  return null
}

/** The starting text of a new document: empty Markdown, or the minimal HTML shell titled by the filename. */
export function initialDocumentContent(filename: string): string {
  if (!filename.endsWith('.html')) return ''
  const title = filename.slice(0, -'.html'.length).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  return `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${title}</title>\n</head>\n<body>\n</body>\n</html>\n`
}
