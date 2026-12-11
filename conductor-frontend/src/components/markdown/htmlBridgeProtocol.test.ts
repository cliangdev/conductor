import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  buildThemeMessage, isFreshLinkGesture, LINK_CLICK_WINDOW_MS, MAX_BRIDGE_ITEMS, openFrameLink, parseBridgeMessage, safeLinkUrl,
} from './htmlBridgeProtocol'

const msg = (data: Record<string, unknown>) => ({ source: 'conductor-bridge', ...data })

describe('parseBridgeMessage', () => {
  it('accepts openLink with a non-empty href and rejects the rest', () => {
    expect(parseBridgeMessage(msg({ type: 'openLink', href: 'https://example.com' }))).toEqual({
      type: 'openLink',
      href: 'https://example.com',
    })
    expect(parseBridgeMessage(msg({ type: 'openLink', href: '' }))).toBeNull()
    expect(parseBridgeMessage(msg({ type: 'openLink' }))).toBeNull()
    expect(parseBridgeMessage(msg({ type: 'openLink', href: 42 }))).toBeNull()
    expect(parseBridgeMessage(msg({ type: 'openLink', href: 'https://x.co/' + 'a'.repeat(3000) }))).toBeNull()
  })

  it('accepts a layout message and rejects malformed ones', () => {
    expect(
      parseBridgeMessage(
        msg({ type: 'layout', scrollY: 120, viewportH: 800, tops: [{ id: 'c1', top: 340 }, { id: 'c2', top: 900 }] })
      )
    ).toEqual({
      type: 'layout',
      scrollY: 120,
      viewportH: 800,
      tops: [{ id: 'c1', top: 340 }, { id: 'c2', top: 900 }],
    })
    expect(parseBridgeMessage(msg({ type: 'layout', scrollY: 0, viewportH: 600, tops: [] }))).toEqual({
      type: 'layout',
      scrollY: 0,
      viewportH: 600,
      tops: [],
    })
    expect(parseBridgeMessage(msg({ type: 'layout', viewportH: 600, tops: [] }))).toBeNull()
    expect(parseBridgeMessage(msg({ type: 'layout', scrollY: 0, viewportH: 600 }))).toBeNull()
    expect(parseBridgeMessage(msg({ type: 'layout', scrollY: NaN, viewportH: 600, tops: [] }))).toBeNull()
    expect(parseBridgeMessage(msg({ type: 'layout', scrollY: 0, viewportH: 600, tops: [{ id: 1, top: 2 }] }))).toBeNull()
    expect(parseBridgeMessage(msg({ type: 'layout', scrollY: 0, viewportH: 600, tops: [{ id: 'a', top: 'x' }] }))).toBeNull()
  })

  it('accepts only the thread-navigation keys', () => {
    expect(parseBridgeMessage(msg({ type: 'key', key: 'j' }))).toEqual({ type: 'key', key: 'j' })
    expect(parseBridgeMessage(msg({ type: 'key', key: 'Escape' }))).toEqual({ type: 'key', key: 'Escape' })
    expect(parseBridgeMessage(msg({ type: 'key', key: 'x' }))).toBeNull()
  })

  it('requires the bridge envelope', () => {
    expect(parseBridgeMessage({ type: 'openLink', href: 'https://example.com' })).toBeNull()
    expect(parseBridgeMessage(null)).toBeNull()
  })
})

describe('safeLinkUrl', () => {
  it('allows http, https, mailto and tel', () => {
    for (const href of ['http://a.co', 'https://a.co/x?y=1#z', 'mailto:a@b.co', 'tel:+15551234']) {
      expect(safeLinkUrl(href)).not.toBeNull()
    }
  })

  it('rejects everything else, including unparseable and relative URLs', () => {
    for (const href of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,<script>1</script>',
      'blob:https://a.co/uuid',
      'file:///etc/passwd',
      'about:srcdoc',
      '//evil.example/x',
      'other.html',
      '#hash',
      '',
    ]) {
      expect(safeLinkUrl(href), href).toBeNull()
    }
  })
})

describe('openFrameLink', () => {
  afterEach(() => vi.restoreAllMocks())

  it('opens http(s) in a new tab with noopener,noreferrer', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    expect(openFrameLink('https://example.com/a')).toBe(true)
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer')
  })

  it('opens nothing for a disallowed URL', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    expect(openFrameLink('javascript:alert(1)')).toBe(false)
    expect(openFrameLink('data:text/html,hi')).toBe(false)
    expect(open).not.toHaveBeenCalled()
  })
})

describe('theme message', () => {
  it('carries plain colours only', () => {
    expect(buildThemeMessage('hsl(45 90% 55% / 0.28)', 'rgba(255, 159, 10, .6)')).toEqual({
      type: 'theme',
      highlight: 'hsl(45 90% 55% / 0.28)',
      active: 'rgba(255, 159, 10, .6)',
    })
    expect(buildThemeMessage(' #fa0 ', 'hsl(1 2% 3%)')).toMatchObject({ highlight: '#fa0' })
  })

  it('refuses anything that could carry other CSS or script', () => {
    for (const bad of ['red; } body { display:none', 'url(x)}', '</style><script>', 'a{b}', '', 'x'.repeat(65), 'rgb(1,2,3);']) {
      expect(buildThemeMessage(bad, 'red')).toBeNull()
      expect(buildThemeMessage('red', bad)).toBeNull()
    }
  })
})

describe('COND-136 openLink only counts right after a real click in the frame (TP-136)', () => {
  const now = 1_000_000

  it('keeps the click time the bridge sent, and drops a time that is not a number', () => {
    expect(parseBridgeMessage(msg({ type: 'openLink', href: 'https://example.com', at: now }))).toEqual({
      type: 'openLink', href: 'https://example.com', at: now,
    })
    expect(parseBridgeMessage(msg({ type: 'openLink', href: 'https://example.com', at: 'now' }))).toEqual({
      type: 'openLink', href: 'https://example.com',
    })
  })

  it('is honoured within a second of a click while the browser reports user activation', () => {
    expect(isFreshLinkGesture({ at: now - 10 }, now, true)).toBe(true)
    expect(isFreshLinkGesture({ at: now - LINK_CLICK_WINDOW_MS }, now, true)).toBe(true)
  })

  it('is ignored without user activation, however fresh the message says it is', () => {
    expect(isFreshLinkGesture({ at: now }, now, false)).toBe(false)
  })

  it('is ignored when the click was more than a second ago, is in the future, or is missing', () => {
    expect(isFreshLinkGesture({ at: now - LINK_CLICK_WINDOW_MS - 1 }, now, true)).toBe(false)
    expect(isFreshLinkGesture({ at: now + 5_000 }, now, true)).toBe(false)
    expect(isFreshLinkGesture({}, now, true)).toBe(false)
    expect(isFreshLinkGesture({ at: Number.NaN }, now, true)).toBe(false)
  })
})

describe('COND-136 the anchored and layout lists are capped', () => {
  it('accepts exactly the cap and rejects one more', () => {
    const results = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, found: true, top: i }))
    const tops = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, top: i }))
    expect(MAX_BRIDGE_ITEMS).toBe(1000)
    expect(parseBridgeMessage(msg({ type: 'anchored', results: results(1000) }))).not.toBeNull()
    expect(parseBridgeMessage(msg({ type: 'anchored', results: results(1001) }))).toBeNull()
    expect(parseBridgeMessage(msg({ type: 'layout', scrollY: 0, viewportH: 1, tops: tops(1000) }))).not.toBeNull()
    expect(parseBridgeMessage(msg({ type: 'layout', scrollY: 0, viewportH: 1, tops: tops(1001) }))).toBeNull()
  })
})
