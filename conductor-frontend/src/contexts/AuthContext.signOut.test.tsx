import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, act, waitFor } from '@testing-library/react'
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
})
