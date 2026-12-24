import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act, waitFor } from '@testing-library/react'
import { useDocumentDraft, allowDocumentDrafts } from '@/components/workitems/useDocumentDraft'
import { renderHook } from '@testing-library/react'
import * as api from '@/lib/api'
import { AuthProvider, useAuth } from './AuthContext'

vi.mock('@/lib/firebase', () => ({ getFirebaseAuth: () => ({ currentUser: null }) }))
vi.mock('firebase/auth', () => ({ signOut: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/api', () => ({ apiPost: vi.fn().mockResolvedValue({}), setOnUnauthorized: vi.fn() }))

const user = { id: 'user-1', name: 'T', email: 't@example.com', avatarUrl: null, displayName: null }

describe('signOut (TP-87)', () => {
  beforeEach(() => {
    localStorage.clear()
    document.cookie = 'access_token=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT'
  })

  it('still clears the token, the stored user and the cookie', async () => {
    localStorage.setItem('access_token', 'tok')
    localStorage.setItem('user', JSON.stringify(user))
    const ref: { current: ReturnType<typeof useAuth> | null } = { current: null }
    function C() { ref.current = useAuth(); return null }
    render(<AuthProvider><C /></AuthProvider>)
    await waitFor(() => expect(ref.current?.user).toEqual(user))
    expect(document.cookie).toContain('access_token=tok')

    await act(async () => { await ref.current?.signOut() })

    expect(localStorage.getItem('access_token')).toBeNull()
    expect(localStorage.getItem('user')).toBeNull()
    expect(document.cookie).not.toContain('access_token=tok')
    expect(ref.current?.user).toBeNull()
  })

  it('removes every document draft in the browser (AC-P0-3.3)', async () => {
    localStorage.setItem('access_token', 'tok')
    localStorage.setItem('user', JSON.stringify(user))
    localStorage.setItem('doc_draft_user-1_d1', '{}')
    localStorage.setItem('doc_draft_other_d2', '{}')
    const ref: { current: ReturnType<typeof useAuth> | null } = { current: null }
    function C() { ref.current = useAuth(); return null }
    render(<AuthProvider><C /></AuthProvider>)
    await waitFor(() => expect(ref.current?.user).toEqual(user))
    await act(async () => { await ref.current?.signOut() })
    expect(localStorage.getItem('doc_draft_user-1_d1')).toBeNull()
    expect(localStorage.getItem('doc_draft_other_d2')).toBeNull()
  })

  it('removes drafts even when the logout call throws', async () => {
    localStorage.setItem('access_token', 'tok')
    localStorage.setItem('user', JSON.stringify(user))
    localStorage.setItem('doc_draft_user-1_d1', '{}')
    const ref: { current: ReturnType<typeof useAuth> | null } = { current: null }
    function C() { ref.current = useAuth(); return null }
    render(<AuthProvider><C /></AuthProvider>)
    await waitFor(() => expect(ref.current?.user).toEqual(user))
    const firebase = await import('firebase/auth')
    vi.mocked(firebase.signOut).mockRejectedValueOnce(new Error('boom'))
    vi.mocked(api.apiPost).mockResolvedValueOnce({})
    await act(async () => { await ref.current?.signOut().catch(() => {}) })
    expect(localStorage.getItem('doc_draft_user-1_d1')).toBeNull()
  })

  it('a sign-out in another tab clears and locks this tab, so a pending flush writes nothing', async () => {
    allowDocumentDrafts()
    localStorage.setItem('access_token', 'tok')
    localStorage.setItem('user', JSON.stringify(user))
    const ref: { current: ReturnType<typeof useAuth> | null } = { current: null }
    function C() { ref.current = useAuth(); return null }
    render(<AuthProvider><C /></AuthProvider>)
    await waitFor(() => expect(ref.current?.user).toEqual(user))
    const hook = renderHook(() => useDocumentDraft('user-1', 'd1'))
    act(() => hook.result.current.track('typed', 'h', true))

    localStorage.setItem('signed_out_marker', '1') // what the signing-out tab writes before the token goes
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'access_token', newValue: null, oldValue: 'tok' })) })
    hook.unmount()

    expect(localStorage.getItem('doc_draft_user-1_d1')).toBeNull()
  })

  it('a sign-out marker from another tab (set before the token goes) is what clears drafts', async () => {
    allowDocumentDrafts()
    localStorage.setItem('doc_draft_user-1_d1', '{}')
    render(<AuthProvider><></></AuthProvider>)
    localStorage.setItem('signed_out_marker', '1')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'access_token', newValue: null, oldValue: 'tok' })) })
    expect(localStorage.getItem('doc_draft_user-1_d1')).toBeNull()
  })

  it('a sign-out that threw leaves no marker, and the user stays signed in (TP-170)', async () => {
    localStorage.setItem('access_token', 'tok')
    localStorage.setItem('user', JSON.stringify(user))
    const ref: { current: ReturnType<typeof useAuth> | null } = { current: null }
    function C() { ref.current = useAuth(); return null }
    render(<AuthProvider><C /></AuthProvider>)
    await waitFor(() => expect(ref.current?.user).toEqual(user))
    const firebase = await import('firebase/auth')
    vi.mocked(firebase.signOut).mockRejectedValueOnce(new Error('boom'))
    await act(async () => { await ref.current?.signOut().catch(() => {}) })
    expect(localStorage.getItem('signed_out_marker')).toBeNull()
    expect(localStorage.getItem('access_token')).toBe('tok')

    // Still signed in, so what is typed next is kept again.
    const hook = renderHook(() => useDocumentDraft('user-1', 'd9'))
    act(() => hook.result.current.track('typed after', 'h', true))
    hook.unmount()
    expect(localStorage.getItem('doc_draft_user-1_d9')).toContain('typed after')
  })

  it('a sign-out whose logout call failed still completes and leaves the marker', async () => {
    localStorage.setItem('access_token', 'tok')
    localStorage.setItem('user', JSON.stringify(user))
    const ref: { current: ReturnType<typeof useAuth> | null } = { current: null }
    function C() { ref.current = useAuth(); return null }
    render(<AuthProvider><C /></AuthProvider>)
    await waitFor(() => expect(ref.current?.user).toEqual(user))
    vi.mocked(api.apiPost).mockRejectedValueOnce(new Error('offline'))
    await act(async () => { await ref.current?.signOut() })
    expect(localStorage.getItem('signed_out_marker')).not.toBeNull()
    expect(localStorage.getItem('access_token')).toBeNull()
  })

  it('signOut leaves the marker for other tabs to read', async () => {
    localStorage.setItem('access_token', 'tok')
    localStorage.setItem('user', JSON.stringify(user))
    const ref: { current: ReturnType<typeof useAuth> | null } = { current: null }
    function C() { ref.current = useAuth(); return null }
    render(<AuthProvider><C /></AuthProvider>)
    await waitFor(() => expect(ref.current?.user).toEqual(user))
    await act(async () => { await ref.current?.signOut() })
    expect(localStorage.getItem('signed_out_marker')).not.toBeNull()
  })

  it('ignores storage events for other keys', async () => {
    allowDocumentDrafts()
    localStorage.setItem('doc_draft_user-1_d1', '{}')
    render(<AuthProvider><></></AuthProvider>)
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue: null })) })
    expect(localStorage.getItem('doc_draft_user-1_d1')).toBe('{}')
  })
})

describe('expired session keeps drafts (TP-170, AC-P0-3.1, AC-P0-3.3)', () => {
  const setup = async () => {
    allowDocumentDrafts()
    localStorage.clear()
    localStorage.setItem('access_token', 'tok')
    localStorage.setItem('user', JSON.stringify(user))
    localStorage.setItem('doc_draft_user-1_d1', '{"mine":1}')
    const ref: { current: ReturnType<typeof useAuth> | null } = { current: null }
    function C() { ref.current = useAuth(); return null }
    render(<AuthProvider><C /></AuthProvider>)
    await waitFor(() => expect(ref.current?.user).toEqual(user))
    return ref
  }

  it('the 401 handler clears the session but keeps drafts and still lets the editor flush its last keystrokes', async () => {
    await setup()
    const handler = vi.mocked(api.setOnUnauthorized).mock.calls.at(-1)![0] as () => void
    act(() => { handler() })
    expect(localStorage.getItem('access_token')).toBeNull()
    expect(localStorage.getItem('doc_draft_user-1_d1')).toBe('{"mine":1}')
    const hook = renderHook(() => useDocumentDraft('user-1', 'd2'))
    act(() => hook.result.current.track('last words', 'h', true))
    hook.unmount()
    expect(localStorage.getItem('doc_draft_user-1_d2')).toContain('last words')
  })

  it('an access_token removal without a sign-out marker (expiry in another tab) keeps drafts', async () => {
    await setup()
    localStorage.removeItem('access_token')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'access_token', newValue: null, oldValue: 'tok' })) })
    expect(localStorage.getItem('doc_draft_user-1_d1')).toBe('{"mine":1}')
  })

  it('the same user signing in again keeps their drafts', async () => {
    const ref = await setup()
    localStorage.removeItem('access_token')
    localStorage.removeItem('user')
    vi.mocked(api.apiPost).mockResolvedValueOnce({ user, accessToken: 'tok2' })
    process.env.NEXT_PUBLIC_AUTH_MODE = 'local'
    await act(async () => { await ref.current?.signInWithEmail('t@example.com', 'x') })
    delete process.env.NEXT_PUBLIC_AUTH_MODE
    expect(localStorage.getItem('doc_draft_user-1_d1')).toBe('{"mine":1}')
  })

  it('a different user signing in deletes every draft that is not theirs', async () => {
    const ref = await setup()
    localStorage.setItem('doc_draft_user-2_d9', '{"theirs":1}')
    vi.mocked(api.apiPost).mockResolvedValueOnce({ user: { ...user, id: 'user-2' }, accessToken: 'tok2' })
    process.env.NEXT_PUBLIC_AUTH_MODE = 'local'
    await act(async () => { await ref.current?.signInWithEmail('o@example.com', 'x') })
    delete process.env.NEXT_PUBLIC_AUTH_MODE
    expect(localStorage.getItem('doc_draft_user-1_d1')).toBeNull()
    expect(localStorage.getItem('doc_draft_user-2_d9')).toBe('{"theirs":1}')
  })
})

describe('another user signs in from a second tab (TP-170, AC-P0-3.3)', () => {
  it('this tab clears the old user\'s drafts and writes none after the stored user changed', async () => {
    allowDocumentDrafts()
    localStorage.clear()
    localStorage.setItem('access_token', 'tokA')
    localStorage.setItem('user', JSON.stringify(user))
    localStorage.setItem('doc_draft_user-1_d1', '{"a":1}')
    const ref: { current: ReturnType<typeof useAuth> | null } = { current: null }
    function C() { ref.current = useAuth(); return null }
    render(<AuthProvider><C /></AuthProvider>)
    await waitFor(() => expect(ref.current?.user).toEqual(user))
    const hook = renderHook(() => useDocumentDraft('user-1', 'd2'))
    act(() => hook.result.current.track('A typed', 'h', true))

    const b = { ...user, id: 'user-2' }
    localStorage.setItem('access_token', 'tokB')
    localStorage.setItem('user', JSON.stringify(b))
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'user', newValue: JSON.stringify(b), oldValue: JSON.stringify(user) })) })
    hook.unmount()

    expect(localStorage.getItem('doc_draft_user-1_d1')).toBeNull()
    expect(localStorage.getItem('doc_draft_user-1_d2')).toBeNull()
  })

  it('a storage event for the same user changes nothing', async () => {
    allowDocumentDrafts()
    localStorage.clear()
    localStorage.setItem('access_token', 'tokA')
    localStorage.setItem('user', JSON.stringify(user))
    localStorage.setItem('doc_draft_user-1_d1', '{"a":1}')
    render(<AuthProvider><></></AuthProvider>)
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'user', newValue: JSON.stringify(user) })) })
    expect(localStorage.getItem('doc_draft_user-1_d1')).toBe('{"a":1}')
  })
})
