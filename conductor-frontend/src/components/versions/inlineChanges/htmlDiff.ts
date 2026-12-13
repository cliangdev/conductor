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
const OPAQUE_ELEMENTS = new Set([
  'script', 'style', 'head', 'svg', 'template',
  // RCDATA / raw-text elements: ins/del would render as literal text there, so they are not diffed.
  'title', 'textarea', 'xmp', 'noscript', 'noembed', 'iframe', 'plaintext',
])
/** Old-side elements re-emitted as their own struck block when a removed run holds them whole. */
const BLOCK_ELEMENTS = new Set([
  'p', 'li', 'ul', 'ol', 'tr', 'td', 'th', 'table', 'thead', 'tbody', 'tfoot', 'blockquote',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'div', 'pre',
])
/** Attribute on our `<ins>`/`<del>` markers; unlike `data-change` a document is very unlikely to use it itself. */
export const CHANGE_ATTR = 'data-cdr-change'
/** Attribute on a re-emitted removed block element, so CSS can strike and tint the whole block. */
export const CHANGE_BLOCK_ATTR = 'data-cdr-change-block'

const tagNameOf = (tag: string) => /^<\/?([a-zA-Z][a-zA-Z0-9-]*)/.exec(tag)?.[1]?.toLowerCase()

/**
 * Renders one removed run. Whole, balanced block elements from the old side are re-emitted (marked with
 * CHANGE_BLOCK_ATTR) with their text in `<del>`; anything unbalanced, inline, void or non-block falls back to
 * text-only in `<del>`. Tags are opaque substrings of the old input and nothing is decoded; on the markdown path
 * the old side is MarkdownRenderer's escaped output, so this adds no new markup source. Opaque elements
 * (script, style, ...) never reach here: they are dropped before a run collects tokens.
 */
function renderRemoved(tokens: Token[], n: number): string {
  const keep = new Set<number>()
  const stack: { name: string; idx: number }[] = []
  tokens.forEach((t, idx) => {
    if (t.kind !== 'tag') return
    const name = tagNameOf(t.text)
    if (!name || !BLOCK_ELEMENTS.has(name) || t.text.endsWith('/>')) return
    if (!t.text.startsWith('</')) { stack.push({ name, idx }); return }
    const at = stack.map((s) => s.name).lastIndexOf(name)
    if (at === -1) return
    const open = stack[at]!
    stack.length = at
    keep.add(open.idx)
    keep.add(idx)
  })
  const mark = `${CHANGE_ATTR}="${n}"`
  let out = ''
  let text = ''
  const flushText = () => {
    if (text === '') return
    out += text.trim() === '' ? text : `<del ${mark}>${text}</del>`
    text = ''
  }
  tokens.forEach((t, idx) => {
    if (t.kind === 'text' || t.kind === 'space') { text += t.text; return }
    if (!keep.has(idx)) return
    flushText()
    out += t.text.startsWith('</') ? t.text : `${t.text.slice(0, -1)} ${CHANGE_BLOCK_ATTR}>`
  })
  flushText()
  return out
}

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

/** Elements whose content is text up to the first closer; the browser never nests them. */
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'title', 'textarea', 'xmp', 'noscript', 'noembed', 'iframe'])

/**
 * End index (exclusive) of the element opened by the tag ending at `from`. Raw-text and RCDATA elements end at
 * the first closer, `plaintext` never ends, and the rest (svg, template, head) count nested same-name elements.
 */
function elementEnd(src: string, lower: string, name: string, from: number, spent: { chars: number }): number {
  if (name === 'plaintext') return src.length
  if (RAW_TEXT_ELEMENTS.has(name)) {
    const first = new RegExp(`</${name}(?=[\\s/>])`, 'g')
    first.lastIndex = from
    const m = first.exec(lower)
    if (!m) return src.length
    const close = tagEnd(src, m.index, spent)
    return close === -1 ? src.length : close
  }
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

interface Op { t: Token; op: 'eq' | 'add' | 'del' }

const isBlockOpen = (t: Token) => {
  const name = t.kind === 'tag' && !t.text.startsWith('</') && !t.text.endsWith('/>') ? tagNameOf(t.text) : undefined
  return name !== undefined && BLOCK_ELEMENTS.has(name)
}

/**
 * jsdiff may align a removed `<p>gone</p>` as `gone</p><p>` after the shared `<p>`. Slide such a run left over
 * the identical preceding token, so the removed run holds the whole element. Content is unchanged: the same
 * tokens are kept on the new side.
 */
function slideRemovedBlocks(ops: Op[]): void {
  let s = 0
  while (s < ops.length) {
    if (ops[s]!.op !== 'del') { s++; continue }
    let e = s
    while (e < ops.length && ops[e]!.op === 'del') e++
    while (s > 0 && ops[s - 1]!.op === 'eq' && ops[e]?.op !== 'add'
      && isBlockOpen(ops[e - 1]!.t) && ops[s - 1]!.t.text === ops[e - 1]!.t.text) {
      ops[s - 1] = { t: ops[s - 1]!.t, op: 'del' }
      ops[e - 1] = { t: ops[e - 1]!.t, op: 'eq' }
      s--
      e--
    }
    s = e + 1
  }
}

/**
 * Marks what changed between two serialized HTML documents: inserted words in `<ins data-cdr-change="N">`,
 * removed words in `<del data-cdr-change="N">`, numbered from 0 in document order. Markup comes from the new side
 * (a removed run's whole block elements are re-emitted as struck blocks, other removed tags are dropped, text stays inside `<del>`). Tokens are never decoded or re-encoded, so escaped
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
  let run: { tag: 'ins' | 'del'; tokens: Token[] } | null = null
  const flush = () => {
    if (!run) return
    const text = run.tokens.filter((t) => t.kind === 'text' || t.kind === 'space').map((t) => t.text).join('')
    if (text.trim() === '') {
      if (run.tag === 'ins') html += text
    } else {
      html += run.tag === 'ins'
        ? `<ins ${CHANGE_ATTR}="${changes}">${text}</ins>`
        : renderRemoved(run.tokens, changes)
      changes++
    }
    run = null
  }
  const add = (tag: 'ins' | 'del', token: Token) => {
    if (run && run.tag !== tag) flush()
    run ??= { tag, tokens: [] }
    run.tokens.push(token)
  }

  const ops: Op[] = parts.flatMap((part) => {
    const op: Op['op'] = part.added ? 'add' : part.removed ? 'del' : 'eq'
    return part.value.map((k) => ({ t: byKey.get(k)!, op }))
  })
  slideRemovedBlocks(ops)
  for (const { t, op } of ops) {
    if (op === 'eq') {
      flush()
      html += t.text
    } else if (t.kind === 'text' || t.kind === 'space') {
      add(op === 'add' ? 'ins' : 'del', t)
    } else if (op === 'add') {
      flush()
      html += t.text
    } else if (t.kind === 'tag') {
      add('del', t)
    }
    // a removed opaque element is dropped
  }
  flush()
  return { html, changes }
}
