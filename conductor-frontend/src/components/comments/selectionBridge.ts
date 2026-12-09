/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Builds the `selection` payload the comment bridge posts to the app, from a DOM range. The
 * mouse/keyboard path (mouseup, keyup) and the touch path (a debounced `selectionchange`) both end here,
 * so a given range yields the same anchor whichever event reported it.
 *
 * This runs inside the sandboxed frame: `htmlBridge.ts` passes it to the frame script via
 * `Function.prototype.toString`, so it must stay self-contained (no imports, no closed-over variables,
 * no helpers the build could inject). `flat` is the result of `flattenText`; `buildQuote` is
 * `lib/textQuote`'s.
 */
export function buildSelectionPayload(range: Range, flat: any, buildQuote: any): any {
  let s = -1
  let e = -1
  for (let i = 0; i < flat.nodes.length; i++) {
    const info = flat.nodes[i]
    if (!range.intersectsNode(info.node)) continue
    const so = range.startContainer === info.node ? range.startOffset : 0
    const eo = range.endContainer === info.node ? range.endOffset : info.chars.length
    if (s < 0) {
      let v = -1
      for (let j = so; j < info.chars.length; j++) {
        if (info.chars[j] >= 0) {
          v = info.chars[j]
          break
        }
      }
      s = v >= 0 ? v : info.end
    }
    for (let j = eo - 1; j >= 0; j--) {
      if (info.chars[j] >= 0) {
        e = info.chars[j] + 1
        break
      }
    }
  }
  if (s < 0 || e <= s) return null
  const q = buildQuote(flat.text, s, e)
  if (!q.exact) return null
  const c: Node = range.commonAncestorContainer
  const el: Element | null = c.nodeType === 1 ? (c as Element) : c.parentElement
  const sec = el ? el.closest('[id]') : null
  let sectionId: string | undefined
  let sectionTitle: string | undefined
  if (sec && sec.id) {
    sectionId = sec.id.slice(0, 255)
    const heading = /^H[1-6]$/.test(sec.tagName) ? sec : sec.querySelector('h1,h2,h3,h4,h5,h6')
    const title = heading ? (heading.textContent || '').replace(/\s+/g, ' ').trim() : ''
    if (title) sectionTitle = title.slice(0, 500)
  }
  const b = range.getBoundingClientRect()
  return {
    type: 'selection',
    exact: q.exact,
    prefix: q.prefix,
    suffix: q.suffix,
    sectionId: sectionId,
    sectionTitle: sectionTitle,
    rect: { top: b.top, left: b.left, right: b.right, bottom: b.bottom, width: b.width, height: b.height },
  }
}
