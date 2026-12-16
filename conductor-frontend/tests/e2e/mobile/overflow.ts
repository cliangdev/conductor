import type { Page } from '@playwright/test'

export interface Overflow {
  innerWidth: number
  docScrollWidth: number
  mainScrollWidth: number
  mainClientWidth: number
  /** Visible elements poking past the right edge that no horizontal scroller contains. */
  offenders: string[]
  ok: boolean
}

/**
 * Three signals, because one is not enough: the app shell is `fixed inset-0 overflow-hidden`, so the
 * document never grows sideways (documentElement.scrollWidth <= innerWidth even on a broken page), and
 * ancestors with overflow-hidden clip a too-wide child without raising any scrollWidth. So besides the
 * document and `<main>` widths, walk the elements and flag any that extends past the viewport and is
 * not inside an explicit overflow-x-auto scroller, a pan/zoom canvas, a fixed overlay, or a hidden subtree.
 */
export async function measureOverflow(page: Page): Promise<Overflow> {
  // The configured viewport, not window.innerWidth: mobile Chrome widens the layout viewport to fit an
  // over-wide page, which would make every overflow compare equal to itself.
  const width = page.viewportSize()!.width
  return page.evaluate((innerWidth) => {
    const docScrollWidth = document.documentElement.scrollWidth
    const main = document.querySelector('main')
    const mainScrollWidth = main?.scrollWidth ?? 0
    const mainClientWidth = main?.clientWidth ?? 0

    const exempt = (el: Element): boolean => {
      for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
        const s = getComputedStyle(n)
        if (s.display === 'none' || s.visibility === 'hidden' || n.getAttribute('aria-hidden') === 'true') return true
        // The app shell itself is fixed; only overlays inside it (drawers, toasts, modals) are exempt.
        if (s.position === 'fixed' && !(main && n.contains(main))) return true
        // Only an explicit `overflow-x-auto|scroll` utility marks an intentional sideways scroller (a
        // table wrapper). `overflow-y-auto` layout panes compute overflow-x to auto as well, and a child
        // poking out of one of those is the very bug being looked for.
        // A pan/zoom canvas (react-flow, or anything marked data-pan-canvas) clips and pans its content
        // by design; the canvas box itself is still checked as its own element. The same goes for a Monaco
        // editor: its inner scroll layers (lines-content is ~16.7M px wide) are clipped by the editor box.
        if (n !== el && (n.classList.contains('react-flow') || n.hasAttribute('data-pan-canvas') || n.classList.contains('monaco-editor'))) return true
        if (n !== el && (s.overflowX === 'auto' || s.overflowX === 'scroll') && /(^|\s)([\w-]+:)*overflow-x-(auto|scroll)(\s|$)/.test(String(n.className))) return true
      }
      return false
    }
    const describe = (el: Element) => {
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : ''
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''} right=${Math.round(el.getBoundingClientRect().right)}`
    }

    const offenders: string[] = []
    for (const el of Array.from(document.body.querySelectorAll('*'))) {
      if (offenders.length >= 5) break
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0 || r.right <= innerWidth + 1) continue
      if (!exempt(el)) offenders.push(describe(el))
    }

    return {
      innerWidth,
      docScrollWidth,
      mainScrollWidth,
      mainClientWidth,
      offenders,
      ok: docScrollWidth <= innerWidth && mainScrollWidth <= mainClientWidth && offenders.length === 0,
    }
  }, width)
}
