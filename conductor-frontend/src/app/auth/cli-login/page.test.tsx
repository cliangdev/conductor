import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

let searchParams: Record<string, string | null> = { port: '3131' }
vi.mock('next/navigation', () => ({
  useSearchParams: () => ({ get: (key: string) => searchParams[key] ?? null }),
}))

vi.mock('@/lib/firebase', () => ({
  getFirebaseAuth: vi.fn().mockReturnValue({}),
}))

vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class MockGoogleAuthProvider {},
  signInWithPopup: vi.fn(),
  getIdToken: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  createUserWithEmailAndPassword: vi.fn(),
  updateProfile: vi.fn(),
  sendEmailVerification: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}))

import * as firebaseAuth from 'firebase/auth'
import * as api from '@/lib/api'
import CliLoginPage from './page'

const mockWindowLocation = { href: '' }
Object.defineProperty(window, 'location', { value: mockWindowLocation, writable: true })

const CLI_KEYS_WITH_VALUE = [
  { id: 'key-1', key: 'uk_existing5678', maskedKey: '****5678', label: 'CLI key', createdAt: '2024-06-01T00:00:00Z' },
]
const NO_CLI_KEYS: never[] = []
const PROJECTS = [{ id: 'proj-1', name: 'My Project' }]
const ME = { email: 'user@example.com' }
const NEW_KEY = { id: 'new-key-id', key: 'uk_newkey1234', maskedKey: '****1234', label: 'CLI key', createdAt: '2024-01-01T00:00:00Z' }

function mockApiGetWith(cliKeys: typeof CLI_KEYS_WITH_VALUE | never[]) {
  vi.mocked(api.apiGet).mockImplementation(async (url: string) => {
    if (url === '/api/v1/api-keys') return cliKeys
    if (url === '/api/v1/projects') return PROJECTS
    if (url === '/api/v1/auth/me') return ME
    return {}
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockWindowLocation.href = ''
  searchParams = { port: '3131' }

  vi.mocked(firebaseAuth.signInWithPopup).mockResolvedValue({
    user: { emailVerified: true },
  } as Awaited<ReturnType<typeof firebaseAuth.signInWithPopup>>)

  vi.mocked(firebaseAuth.getIdToken).mockResolvedValue('firebase-id-token')

  vi.mocked(api.apiPost).mockImplementation(async (url: string) => {
    if (url === '/api/v1/auth/firebase') return { accessToken: 'test-access-token' }
    if (url === '/api/v1/api-keys') return NEW_KEY
    return {}
  })

  mockApiGetWith(NO_CLI_KEYS)
})

describe('CliLoginPage', () => {
  it('renders sign-in button initially', () => {
    render(<CliLoginPage />)
    expect(screen.getByRole('button', { name: /continue with google/i })).toBeInTheDocument()
  })

  it('auto-creates key and redirects when no existing CLI keys', async () => {
    render(<CliLoginPage />)
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))

    await waitFor(() => {
      expect(api.apiPost).toHaveBeenCalledWith('/api/v1/api-keys', { label: 'CLI key' }, 'test-access-token')
    })

    await waitFor(() => {
      expect(mockWindowLocation.href).toMatch(/^http:\/\/127\.0\.0\.1:3131\/oauth\/callback\?/)
      expect(mockWindowLocation.href).toContain('apiKey=uk_newkey1234')
      expect(mockWindowLocation.href).toContain('projectId=proj-1')
    })
  })

  it('shows key picker when existing CLI keys are present', async () => {
    mockApiGetWith(CLI_KEYS_WITH_VALUE)

    render(<CliLoginPage />)
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))

    await waitFor(() => {
      expect(screen.getByText(/select an api key/i)).toBeInTheDocument()
    })

    expect(screen.getByText('****5678')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^use$/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /create a new key/i })).toBeInTheDocument()
  })

  it('completes login when Use button is clicked', async () => {
    mockApiGetWith(CLI_KEYS_WITH_VALUE)

    render(<CliLoginPage />)
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))
    await waitFor(() => screen.getByRole('button', { name: /^use$/i }))

    await userEvent.click(screen.getByRole('button', { name: /^use$/i }))

    await waitFor(() => {
      expect(mockWindowLocation.href).toContain('apiKey=uk_existing5678')
    })
  })

  it('shows unavailable for keys with null key value', async () => {
    vi.mocked(api.apiGet).mockImplementation(async (url: string) => {
      if (url === '/api/v1/api-keys') return [
        { id: 'key-1', key: null, maskedKey: '****abcd', label: 'CLI key', createdAt: '2024-01-01T00:00:00Z' },
      ]
      return {}
    })

    render(<CliLoginPage />)
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))

    await waitFor(() => {
      expect(screen.getByText(/unavailable/i)).toBeInTheDocument()
    })

    expect(screen.queryByRole('button', { name: /^use$/i })).not.toBeInTheDocument()
  })

  it('creates new key without revoking when Create a new key is clicked', async () => {
    mockApiGetWith(CLI_KEYS_WITH_VALUE)

    render(<CliLoginPage />)
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))
    await waitFor(() => screen.getByRole('button', { name: /create a new key/i }))

    await userEvent.click(screen.getByRole('button', { name: /create a new key/i }))

    await waitFor(() => {
      expect(api.apiPost).toHaveBeenCalledWith('/api/v1/api-keys', { label: 'CLI key' }, 'test-access-token')
    })

    await waitFor(() => {
      expect(mockWindowLocation.href).toContain('apiKey=uk_newkey1234')
    })
  })

  it('shows a project picker when the user has multiple projects', async () => {
    const MULTI_PROJECTS = [
      { id: 'proj-1', name: 'Rexcipe Engineering' },
      { id: 'proj-2', name: 'Conductor' },
    ]
    vi.mocked(api.apiGet).mockImplementation(async (url: string) => {
      if (url === '/api/v1/api-keys') return NO_CLI_KEYS
      if (url === '/api/v1/projects') return MULTI_PROJECTS
      if (url === '/api/v1/auth/me') return ME
      return {}
    })

    render(<CliLoginPage />)
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))

    await waitFor(() => {
      expect(screen.getByText(/select a project/i)).toBeInTheDocument()
    })
    expect(screen.getByText('Rexcipe Engineering')).toBeInTheDocument()
    expect(screen.getByText('Conductor')).toBeInTheDocument()

    // No redirect happened yet — the user must choose.
    expect(mockWindowLocation.href).toBe('')

    await userEvent.click(screen.getByText('Conductor'))

    await waitFor(() => {
      expect(mockWindowLocation.href).toContain('projectId=proj-2')
      expect(mockWindowLocation.href).toContain('apiKey=uk_newkey1234')
    })
  })

  it('shows error message when sign in fails', async () => {
    vi.mocked(firebaseAuth.signInWithPopup).mockRejectedValue(new Error('Popup closed'))

    render(<CliLoginPage />)
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))

    await waitFor(() => {
      expect(screen.getByText(/popup closed/i)).toBeInTheDocument()
    })
  })

  it('offers email sign-in and mints a key through the same flow', async () => {
    const fbUser = { emailVerified: true, reload: vi.fn() }
    vi.mocked(firebaseAuth.signInWithEmailAndPassword).mockResolvedValue({
      user: fbUser,
    } as unknown as Awaited<ReturnType<typeof firebaseAuth.signInWithEmailAndPassword>>)

    render(<CliLoginPage />)
    await userEvent.type(screen.getByLabelText('Email'), 'user@example.com')
    await userEvent.type(screen.getByLabelText('Password'), 'correct-horse')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    await waitFor(() => {
      expect(firebaseAuth.signInWithEmailAndPassword).toHaveBeenCalledWith(
        expect.anything(),
        'user@example.com',
        'correct-horse',
      )
    })
    expect(firebaseAuth.getIdToken).toHaveBeenCalledWith(fbUser, true)
    await waitFor(() => {
      expect(api.apiPost).toHaveBeenCalledWith('/api/v1/api-keys', { label: 'CLI key' }, 'test-access-token')
      expect(mockWindowLocation.href).toContain('apiKey=uk_newkey1234')
    })
  })

  it('asks an unverified email user to verify instead of calling the backend', async () => {
    const fbUser = { emailVerified: false, reload: vi.fn().mockResolvedValue(undefined) }
    vi.mocked(firebaseAuth.signInWithEmailAndPassword).mockResolvedValue({
      user: fbUser,
    } as unknown as Awaited<ReturnType<typeof firebaseAuth.signInWithEmailAndPassword>>)

    render(<CliLoginPage />)
    await userEvent.type(screen.getByLabelText('Email'), 'user@example.com')
    await userEvent.type(screen.getByLabelText('Password'), 'correct-horse')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(await screen.findByText(/check your inbox/i)).toBeInTheDocument()
    expect(api.apiPost).not.toHaveBeenCalled()
    expect(mockWindowLocation.href).toBe('')
  })
})

describe('CliLoginPage callback hardening', () => {
  const STATE = 'abcdefghijklmnop0123456789_-ABCD'

  it('redirects to the exact loopback URL for a valid port and echoes state', async () => {
    searchParams = { port: '3131', state: STATE }
    render(<CliLoginPage />)
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))
    await waitFor(() => expect(mockWindowLocation.href).not.toBe(''))
    expect(mockWindowLocation.href).toBe(
      `http://127.0.0.1:3131/oauth/callback?state=${STATE}&apiKey=uk_newkey1234&projectId=proj-1&projectName=My+Project&email=user%40example.com`,
    )
  })

  it('omits state from the redirect when none was given (old CLI)', async () => {
    render(<CliLoginPage />)
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }))
    await waitFor(() => expect(mockWindowLocation.href).not.toBe(''))
    expect(mockWindowLocation.href).not.toContain('state=')
  })

  it.each([
    ['1@evil.example'],
    ['3131@evil'],
    ['3131/../x'],
    ['99999'],
    ['80'],
    ['3130'],
    ['3200'],
    [''],
    ['03131x'],
  ])('rejects port %j: shows an error, creates no key, never redirects', async (port) => {
    searchParams = { port }
    render(<CliLoginPage />)
    expect(screen.getByText(/this sign-in link is broken/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /continue with google/i })).not.toBeInTheDocument()
    expect(api.apiPost).not.toHaveBeenCalled()
    expect(firebaseAuth.signInWithPopup).not.toHaveBeenCalled()
    expect(mockWindowLocation.href).toBe('')
  })

  it('rejects a missing port', () => {
    searchParams = {}
    render(<CliLoginPage />)
    expect(screen.getByText(/this sign-in link is broken/i)).toBeInTheDocument()
  })

  it.each([['short'], ['has space 0123456789'], ['evil&x=1abcdefghijklmnop'], ['a'.repeat(129)], ['']])(
    'rejects bad state %j',
    (state) => {
      searchParams = { port: '3131', state }
      render(<CliLoginPage />)
      expect(screen.getByText(/this sign-in link is broken/i)).toBeInTheDocument()
      expect(api.apiPost).not.toHaveBeenCalled()
    },
  )
})
