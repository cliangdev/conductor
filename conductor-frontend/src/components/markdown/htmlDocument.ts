/**
 * Prepares a stored HTML Work Item document for the sandboxed viewer frame.
 *
 * Three things are added at render time and never stored: a Content-Security-Policy `<meta>`, placed
 * before any of the page's own markup, that limits what the page can load or send, a base `<style>`
 * right after it, and the comment bridge script (see `htmlBridge.ts`). The page keeps running its own
 * inline scripts and loading fonts and pinned CDN libraries; it just
 * cannot make network requests (`connect-src 'none'`), submit forms, or rebase its URLs.
 */

const CDN_SCRIPTS = [
  'https://cdnjs.cloudflare.com',
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
  'https://cdn.tailwindcss.com',
  'https://code.jquery.com',
]

export const HTML_DOCUMENT_CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' ${CDN_SCRIPTS.join(' ')}`,
  "style-src 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net https://unpkg.com",
  'font-src https://fonts.gstatic.com data:',
  'img-src data: blob: https:',
  'media-src data: blob: https:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ')

/** The viewer frame's sandbox: scripts run, but with an opaque origin (no `allow-same-origin`). */
export const HTML_FRAME_SANDBOX = 'allow-scripts'

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${HTML_DOCUMENT_CSP}">`

/**
 * End offset of a doctype at the very start of the document (after an optional BOM, whitespace and
 * comments), or 0 when there is none. Only a leading doctype counts: one further down is page content,
 * not the document type. A linear scan, not a regex, so crafted comment runs can't cause backtracking.
 */
function leadingDoctypeEnd(html: string): number {
  let i = html.charCodeAt(0) === 0xfeff ? 1 : 0
  for (;;) {
    while (i < html.length && /\s/.test(html[i])) i++
    if (!html.startsWith('<!--', i)) break
    const close = html.indexOf('-->', i + 4)
    if (close === -1) return 0
    i = close + 3
  }
  if (html.slice(i, i + 9).toLowerCase() !== '<!doctype') return 0
  const end = html.indexOf('>', i + 9)
  return end === -1 ? 0 : end + 1
}

/**
 * The policy goes right after the doctype, or at offset 0 without one — before anything else in the
 * document, whatever it is. It is deliberately not searched for a `<head>`: a `<script>` placed before
 * `<head>` would run before the policy existed. The parser hoists a `<meta>` found before `<html>` or
 * `<head>` into the head it implies, so the policy is still the first thing in it.
 */
function insertCsp(html: string): string {
  const at = leadingDoctypeEnd(html)
  return html.slice(0, at) + CSP_META + HTML_BASE_STYLE + html.slice(at)
}

/**
 * Zero-specificity defaults, ahead of the page's own CSS so any author rule wins: a long unbroken word
 * (a file path in inline code) wraps instead of widening the document, and media never overflows it.
 */
export const HTML_BASE_STYLE = '<style>:where(body){overflow-wrap:break-word}:where(code,kbd,samp){overflow-wrap:anywhere}:where(pre code){overflow-wrap:normal}:where(img,video){max-width:100%;height:auto}</style>'

function insertBridge(html: string, bridge: string): string {
  // "</script" inside the bridge would end the element early; the escaped form is equivalent in JS.
  const script = `<script>${bridge.replace(/<\/script/gi, '<\\/script')}</script>`
  const re = /<\/body\s*>/gi
  let last: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) last = m
  if (!last) return html + script
  return html.slice(0, last.index) + script + html.slice(last.index)
}

/** `bridge` is the comment bridge script; the editor preview passes none and gets the same document without it. */
export function prepareHtmlDocument(html: string, opts: { bridge?: string }): string {
  const withCsp = insertCsp(html)
  return opts.bridge ? insertBridge(withCsp, opts.bridge) : withCsp
}
