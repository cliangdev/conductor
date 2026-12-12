import { diffArrays } from 'diff'
import { MAX_COMPARE_BYTES, utf8Size } from '../compareGuard'

export type HtmlDiffResult = { html: string; changes: number } | { skipped: true }

type TokenKind = 'tag' | 'text' | 'space' | 'opaque'
interface Token { kind: TokenKind; text: string }

const DEFAULT_MAX_TOKENS = 60000
/** Longest edit script jsdiff may search for; a near-total rewrite exceeds it and is reported as skipped. */
const MAX_EDIT_LENGTH = 3000
/** A tag longer than this is treated as text, so a stray `<` costs a bounded scan. */
const MAX_TAG_LENGTH = 20000
/** Elements whose content is not prose: kept exactly as the new side has them. */
const OPAQUE_ELEMENTS = new Set(['script', 'style', 'head', 'svg', 'template'])

/** End index (exclusive) of the tag starting at `start`, honouring quoted attribute values; -1 if unterminated. */
function tagEnd(src: string, start: number, spent: { chars: number }): number {
  let quote = ''
  const limit = Math.min(src.length, start + MAX_TAG_LENGTH)
  for (let i = start + 1; i < limit; i++) {
    const c = src[i]!
    if (quote) { if (c === quote) quote = '' } else if (c === '"' || c === "'") quote = c
    else if (c === '>') return i + 1
  }
  spent.chars += limit - start
  return -1
}

/** End index (exclusive) of the element opened by the tag ending at `from`, counting nested same-name elements. */
function elementEnd(src: string, lower: string, name: string, from: number, spent: { chars: number }): number {
  const re = new RegExp(`<(/?)${name}(?=[\\s/>])`, 'g')
  re.lastIndex = from
  let depth = 1
  let m: RegExpExecArray | null
  while ((m = re.exec(lower)) !== null) {
    depth += m[1] ? -1 : 1
    if (depth === 0) {
      const close = tagEnd(src, m.index, spent)
      return close === -1 ? src.length : close
    }
  }
  return src.length
}

/** Splits serialized HTML into tokens that are exact substrings of the input; joining them returns the input. */
function tokenize(src: string): Token[] {
  const lower = src.toLowerCase()
  const lastGt = src.lastIndexOf('>')
  // Work spent on tags that never closed; past this budget a stray `<` is text, so tokenising stays linear.
  const spent = { chars: 0 }
  const budget = 4 * src.length + 100000
  const out: Token[] = []
  let i = 0
  while (i < src.length) {
    const c = src[i]!
    if (c === '<') {
      if (src.startsWith('<!--', i)) {
        const close = src.indexOf('-->', i + 4)
        const end = close === -1 ? src.length : close + 3
        out.push({ kind: 'tag', text: src.slice(i, end) })
        i = end
        continue
      }
      if (i < lastGt && spent.chars < budget && /[a-zA-Z/!?]/.test(src[i + 1] ?? '')) {
        const end = tagEnd(src, i, spent)
        if (end !== -1) {
          const tag = src.slice(i, end)
          const name = /^<([a-zA-Z][a-zA-Z0-9-]*)/.exec(tag)?.[1]?.toLowerCase()
          if (name && OPAQUE_ELEMENTS.has(name) && !tag.endsWith('/>')) {
            const elEnd = elementEnd(src, lower, name, end, spent)
            out.push({ kind: 'opaque', text: src.slice(i, elEnd) })
            i = elEnd
          } else {
            out.push({ kind: 'tag', text: tag })
            i = end
          }
          continue
        }
      }
      out.push({ kind: 'text', text: '<' })
      i++
      continue
    }
    let j = i + 1
    if (/\s/.test(c)) {
      while (j < src.length && /\s/.test(src[j]!)) j++
      out.push({ kind: 'space', text: src.slice(i, j) })
    } else {
      while (j < src.length && src[j] !== '<' && !/\s/.test(src[j]!)) j++
      out.push({ kind: 'text', text: src.slice(i, j) })
    }
    i = j
  }
  return out
}

/**
 * Marks what changed between two serialized HTML documents: inserted words in `<ins data-change="N">`,
 * removed words in `<del data-change="N">`, numbered from 0 in document order. Markup comes from the new side
 * (removed tags are dropped, their text kept inside `<del>`). Tokens are never decoded or re-encoded, so escaped
 * text stays escaped.
 */
export function diffHtml(oldHtml: string, newHtml: string, opts: { maxTokens?: number } = {}): HtmlDiffResult {
  const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS
  if (utf8Size(oldHtml) > MAX_COMPARE_BYTES || utf8Size(newHtml) > MAX_COMPARE_BYTES) return { skipped: true }
  const oldTokens = tokenize(oldHtml)
  const newTokens = tokenize(newHtml)
  if (oldTokens.length > maxTokens || newTokens.length > maxTokens) return { skipped: true }

  // Tokens are compared by kind and text; one string per token keeps jsdiff's comparison a plain ===.
  const PREFIX: Record<TokenKind, string> = { tag: 'g', text: 't', space: 's', opaque: 'o' }
  const key = (t: Token) => `${PREFIX[t.kind]}${t.text}`
  const byKey = new Map<string, Token>()
  const keyed = (tokens: Token[]) => tokens.map((t) => { const k = key(t); byKey.set(k, t); return k })
  const parts = diffArrays(keyed(oldTokens), keyed(newTokens), { maxEditLength: MAX_EDIT_LENGTH })
  if (!parts) return { skipped: true }

  let html = ''
  let changes = 0
  let run: { tag: 'ins' | 'del'; text: string } | null = null
  const flush = () => {
    if (!run) return
    if (run.text.trim() === '') {
      if (run.tag === 'ins') html += run.text
    } else {
      html += `<${run.tag} data-change="${changes}">${run.text}</${run.tag}>`
      changes++
    }
    run = null
  }
  const addText = (tag: 'ins' | 'del', text: string) => {
    if (run && run.tag !== tag) flush()
    run ??= { tag, text: '' }
    run.text += text
  }

  for (const part of parts) {
    const tokens = part.value.map((k) => byKey.get(k)!)
    for (const t of tokens) {
      if (!part.added && !part.removed) {
        flush()
        html += t.text
      } else if (t.kind === 'text' || t.kind === 'space') {
        addText(part.added ? 'ins' : 'del', t.text)
      } else if (part.added) {
        flush()
        html += t.text
      }
      // a removed tag or opaque element is dropped
    }
  }
  flush()
  return { html, changes }
}
