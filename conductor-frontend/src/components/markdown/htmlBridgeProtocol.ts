import type { TextQuoteAnchor } from '@/components/comments/types'

/**
 * Messages the bridge script posts from the sandboxed frame to the app. The page's own scripts can
 * post to the app too, so every message is validated here and only ever drives UI state — a comment
 * body is typed in the app, never taken from the frame. The only thing a message can make the app do
 * outside the UI is `openLink`, and `safeLinkUrl` re-checks that before anything opens.
 */

export interface SelectionRect {
  top: number
  left: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface AnchorResult {
  id: string
  found: boolean
  top: number
}

export interface LayoutTop {
  id: string
  /** Top of the highlight in the frame's document, in px from the top of the page (not the viewport). */
  top: number
}

export type BridgeMessage =
  | { type: 'ready' }
  | { type: 'selection'; anchor: TextQuoteAnchor; rect: SelectionRect }
  | { type: 'selection-cleared' }
  | { type: 'anchored'; results: AnchorResult[] }
  | { type: 'layout'; scrollY: number; viewportH: number; tops: LayoutTop[] }
  | { type: 'key'; key: 'j' | 'k' | 'Escape' }
  | { type: 'open'; id: string }
  /** `at` is the time (ms since epoch) of the click the bridge saw; see {@link isFreshLinkGesture}. */
  | { type: 'openLink'; href: string; at?: number }

/** An anchor sent to the frame to find and highlight. */
export interface FrameAnchor {
  id: string
  exact: string
  prefix?: string
  suffix?: string
}

/** Most anchors or layout rows one message may carry; more is a page trying to flood the app, so it is dropped. */
export const MAX_BRIDGE_ITEMS = 1000
const MAX_HREF = 2048
const MAX_EXACT = 2000
const MAX_CONTEXT = 64
const MAX_SECTION_ID = 255
const MAX_SECTION_TITLE = 500

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function optionalString(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v.slice(0, max) : undefined
}

function parseRect(v: unknown): SelectionRect | null {
  if (!isRecord(v)) return null
  const { top, left, right, bottom, width, height } = v
  if (![top, left, right, bottom, width, height].every(isNum)) return null
  return { top, left, right, bottom, width, height } as SelectionRect
}

/** Returns the message when `data` is a well-formed bridge message, otherwise null. */
export function parseBridgeMessage(data: unknown): BridgeMessage | null {
  if (!isRecord(data) || data.source !== 'conductor-bridge') return null
  switch (data.type) {
    case 'ready':
      return { type: 'ready' }
    case 'selection-cleared':
      return { type: 'selection-cleared' }
    case 'open':
      return typeof data.id === 'string' && data.id ? { type: 'open', id: data.id } : null
    case 'openLink':
      return typeof data.href === 'string' && data.href.length > 0 && data.href.length <= MAX_HREF
        ? isNum(data.at)
          ? { type: 'openLink', href: data.href, at: data.at }
          : { type: 'openLink', href: data.href }
        : null
    case 'anchored': {
      if (!Array.isArray(data.results) || data.results.length > MAX_BRIDGE_ITEMS) return null
      const results: AnchorResult[] = []
      for (const r of data.results) {
        if (!isRecord(r) || typeof r.id !== 'string' || typeof r.found !== 'boolean') return null
        results.push({ id: r.id, found: r.found, top: isNum(r.top) ? r.top : 0 })
      }
      return { type: 'anchored', results }
    }
    case 'key':
      return data.key === 'j' || data.key === 'k' || data.key === 'Escape' ? { type: 'key', key: data.key } : null
    case 'layout': {
      if (!isNum(data.scrollY) || !isNum(data.viewportH) || !Array.isArray(data.tops) || data.tops.length > MAX_BRIDGE_ITEMS) return null
      const tops: LayoutTop[] = []
      for (const t of data.tops) {
        if (!isRecord(t) || typeof t.id !== 'string' || !isNum(t.top)) return null
        tops.push({ id: t.id, top: t.top })
      }
      return { type: 'layout', scrollY: data.scrollY, viewportH: data.viewportH, tops }
    }
    case 'selection': {
      if (typeof data.exact !== 'string') return null
      const exact = data.exact.trim()
      if (exact.length < 1 || exact.length > MAX_EXACT) return null
      const rect = parseRect(data.rect)
      if (!rect) return null
      const anchor: TextQuoteAnchor = { exact }
      const prefix = optionalString(data.prefix, MAX_CONTEXT)
      const suffix = optionalString(data.suffix, MAX_CONTEXT)
      const sectionId = optionalString(data.sectionId, MAX_SECTION_ID)
      const sectionTitle = optionalString(data.sectionTitle, MAX_SECTION_TITLE)
      if (prefix) anchor.prefix = prefix
      if (suffix) anchor.suffix = suffix
      if (sectionId) anchor.sectionId = sectionId
      if (sectionTitle) anchor.sectionTitle = sectionTitle
      return { type: 'selection', anchor, rect }
    }
    default:
      return null
  }
}

/** A message the app posts to the frame (the frame checks the colours again; see the bridge). */
export type ThemeMessage = { type: 'theme'; highlight: string; active: string }

const SAFE_COLOR = /^[#a-zA-Z0-9(),.%\s/-]{1,64}$/

/** A CSS colour made only of plain colour syntax, so a token value can never smuggle other CSS into the frame. */
export function safeCssColor(v: string): string | null {
  const t = v.trim()
  return SAFE_COLOR.test(t) ? t : null
}

/** The `theme` message carrying the highlight colours, or null when either is not plain colour syntax. */
export function buildThemeMessage(highlight: string, active: string): ThemeMessage | null {
  const h = safeCssColor(highlight)
  const a = safeCssColor(active)
  return h && a ? { type: 'theme', highlight: h, active: a } : null
}

/** Link protocols the app will open on the frame's behalf. */
const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:'])

/**
 * The URL a link message may open, or null. The frame's page scripts can post any `openLink` they like,
 * so the app re-parses the href itself and allows only http(s), mailto and tel: never `javascript:`,
 * `data:`, `blob:` or a relative URL.
 */
export function safeLinkUrl(href: string): URL | null {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  return LINK_PROTOCOLS.has(url.protocol) ? url : null
}

/** How long after a click in the frame an `openLink` still counts. */
export const LINK_CLICK_WINDOW_MS = 1000

/**
 * Whether an `openLink` may open anything. Two things must hold. (1) The browser says the user has just acted:
 * `navigator.userActivation.isActive`. A real click inside the sandboxed frame also activates this parent
 * page, and nothing in the frame can fake that (a synthetic click or a posted message does not set it); a
 * browser without the API fails closed. (2) The message names a click time within {@link LINK_CLICK_WINDOW_MS}
 * of now, which keeps the honest path to about a second. (2) is only as honest as the frame's script: the page
 * can forge the time, so its limit is the browser's activation window (about five seconds): a hostile page can
 * open a link once, right after the user clicked anywhere in it, never on load or on its own timer.
 */
export function isFreshLinkGesture(msg: { at?: number }, now: number, userActive: boolean): boolean {
  if (!userActive || typeof msg.at !== 'number' || !Number.isFinite(msg.at)) return false
  const age = now - msg.at
  return age >= 0 && age <= LINK_CLICK_WINDOW_MS
}

/** True while the browser reports a real user action in this page or a frame inside it. */
export function userActivationIsActive(): boolean {
  return (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive === true
}

/**
 * Opens a link the frame asked for. http(s) opens in a new tab with no opener and no referrer;
 * mailto and tel are handed to the system. Returns false, and does nothing, for anything else.
 */
export function openFrameLink(href: string): boolean {
  const url = safeLinkUrl(href)
  if (!url) return false
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    window.open(url.href, '_blank', 'noopener,noreferrer')
  } else {
    window.location.assign(url.href)
  }
  return true
}
