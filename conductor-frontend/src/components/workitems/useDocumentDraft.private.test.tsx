import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import {
  useDocumentDraft, clearAllDocumentDrafts, allowDocumentDrafts, sweepStaleDocumentDrafts, resetDraftSweepForTests,
} from './useDocumentDraft'

const DAY = 24 * 60 * 60 * 1000
const draft = (savedAt = Date.now() - 1000) => JSON.stringify({ version: 1, text: 'secret', baseHash: 'h', savedAt })

describe('document drafts are private to one user (TP-19)', () => {
  beforeEach(() => { localStorage.clear(); allowDocumentDrafts(); resetDraftSweepForTests(); vi.useFakeTimers() })
  afterEach(() => vi.useRealTimers())

  it('clearAllDocumentDrafts removes every draft, any user, and leaves other keys', () => {
    localStorage.setItem('doc_draft_a_d1', draft())
    localStorage.setItem('doc_draft_b_d2', draft())
    localStorage.setItem('theme', 'dark')
    clearAllDocumentDrafts()
    expect(localStorage.getItem('doc_draft_a_d1')).toBeNull()
    expect(localStorage.getItem('doc_draft_b_d2')).toBeNull()
    expect(localStorage.getItem('theme')).toBe('dark')
  })

  it('user B opening the document is offered nothing after user A signed out', () => {
    localStorage.setItem('doc_draft_a_d1', draft())
    clearAllDocumentDrafts()
    const { result } = renderHook(() => useDocumentDraft('b', 'd1'))
    expect(result.current.offer).toBeNull()
    expect(localStorage.length).toBe(0)
  })

  it('user B is never offered user A\'s draft even without sign-out', () => {
    localStorage.setItem('doc_draft_a_d1', draft())
    const { result } = renderHook(() => useDocumentDraft('b', 'd1'))
    expect(result.current.offer).toBeNull()
  })

  it('a pending debounced write cannot re-create a draft after sign-out', () => {
    const { result } = renderHook(() => useDocumentDraft('a', 'd1'))
    act(() => result.current.track('typed', 'h', true))
    clearAllDocumentDrafts()
    act(() => { vi.advanceTimersByTime(2000) })
    expect(localStorage.length).toBe(0)
  })

  it('the unmount flush cannot re-create a draft after sign-out', () => {
    const { result, unmount } = renderHook(() => useDocumentDraft('a', 'd1'))
    act(() => result.current.track('typed', 'h', true))
    clearAllDocumentDrafts()
    unmount()
    expect(localStorage.length).toBe(0)
  })

  it('writes work again once a new session starts', () => {
    clearAllDocumentDrafts()
    allowDocumentDrafts()
    const { result } = renderHook(() => useDocumentDraft('b', 'd1'))
    act(() => result.current.track('typed', 'h', true))
    act(() => { vi.advanceTimersByTime(2000) })
    expect(localStorage.getItem('doc_draft_b_d1')).not.toBeNull()
  })

  it('the sweep drops drafts older than 7 days and invalid drafts, keeps fresh drafts and other keys', () => {
    localStorage.setItem('doc_draft_a_old', draft(Date.now() - 8 * DAY))
    localStorage.setItem('doc_draft_a_bad', '{"nope":1}')
    localStorage.setItem('doc_draft_a_junk', 'not json')
    localStorage.setItem('doc_draft_a_new', draft())
    localStorage.setItem('other_key', 'x')
    sweepStaleDocumentDrafts()
    expect(localStorage.getItem('doc_draft_a_old')).toBeNull()
    expect(localStorage.getItem('doc_draft_a_bad')).toBeNull()
    expect(localStorage.getItem('doc_draft_a_junk')).toBeNull()
    expect(localStorage.getItem('doc_draft_a_new')).not.toBeNull()
    expect(localStorage.getItem('other_key')).toBe('x')
  })
})

describe('a write checks that its owner is still the stored user (TP-170, AC-P0-3.3)', () => {
  const stored = (id: string) => localStorage.setItem('user', JSON.stringify({ id }))
  beforeEach(() => { localStorage.clear(); allowDocumentDrafts(); resetDraftSweepForTests(); vi.useFakeTimers() })
  afterEach(() => vi.useRealTimers())

  it('the debounce timer writes nothing once another user is stored, and locks later writes', () => {
    stored('a')
    const { result } = renderHook(() => useDocumentDraft('a', 'd1'))
    act(() => result.current.track('A text', 'h', true))
    stored('b') // B signed in from another tab
    act(() => { vi.advanceTimersByTime(2000) })
    expect(localStorage.getItem('doc_draft_a_d1')).toBeNull()
    stored('a')
    act(() => result.current.track('more', 'h', true))
    act(() => { vi.advanceTimersByTime(2000) })
    expect(localStorage.getItem('doc_draft_a_d1')).toBeNull()
  })

  it('the pagehide flush writes nothing once another user is stored', () => {
    stored('a')
    const { result } = renderHook(() => useDocumentDraft('a', 'd1'))
    act(() => result.current.track('A text', 'h', true))
    stored('b')
    act(() => { window.dispatchEvent(new Event('pagehide')) })
    expect(localStorage.getItem('doc_draft_a_d1')).toBeNull()
  })

  it('the unmount flush writes nothing once another user is stored', () => {
    stored('a')
    const hook = renderHook(() => useDocumentDraft('a', 'd1'))
    act(() => hook.result.current.track('A text', 'h', true))
    stored('b')
    hook.unmount()
    expect(localStorage.getItem('doc_draft_a_d1')).toBeNull()
  })

  it('with nobody signed in (an expired session) the text is still written', () => {
    stored('a')
    const hook = renderHook(() => useDocumentDraft('a', 'd1'))
    act(() => hook.result.current.track('A text', 'h', true))
    localStorage.removeItem('user')
    localStorage.removeItem('access_token')
    hook.unmount()
    expect(localStorage.getItem('doc_draft_a_d1')).toContain('A text')
  })

  it('the same user stored keeps writing', () => {
    stored('a')
    const { result } = renderHook(() => useDocumentDraft('a', 'd1'))
    act(() => result.current.track('A text', 'h', true))
    act(() => { vi.advanceTimersByTime(2000) })
    expect(localStorage.getItem('doc_draft_a_d1')).toContain('A text')
  })
})
