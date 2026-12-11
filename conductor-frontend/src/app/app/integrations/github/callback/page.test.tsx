import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

let search = 'installation_id=42&state=st-1&code=c0de&setup_action=install'

vi.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => new URLSearchParams(search),
}))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => mockAuth }))
vi.mock('@/lib/api', () => ({ apiPost: vi.fn() }))

import * as api from '@/lib/api'
import GithubCallbackPage from './page'
import { GITHUB_CALLBACK_MESSAGES } from './messages'

const mockRouter = { push: vi.fn(), replace: vi.fn() }
let mockAuth: { user: { id: string } | null; accessToken: string | null; loading: boolean }

function failWith(code: string | undefined) {
  vi.mocked(api.apiPost).mockRejectedValue(Object.assign(new Error('boom'), { status: 400, code }))
}

describe('GitHub callback page', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    search = 'installation_id=42&state=st-1&code=c0de&setup_action=install'
    mockAuth = { user: { id: 'u1' }, accessToken: 'jwt', loading: false }
  })
  afterEach(() => vi.useRealTimers())

  it('posts what GitHub sent, with the signed-in token, and shows success then goes to the integration', async () => {
    vi.mocked(api.apiPost).mockResolvedValue({ projectId: 'proj-9', accountLogin: 'acme' })
    render(<GithubCallbackPage />)

    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith(
        '/api/v1/integrations/github/installations/complete',
        { installationId: '42', state: 'st-1', code: 'c0de', setupAction: 'install' },
        'jwt',
      ),
    )
    expect(await screen.findByText('GitHub connected')).toBeInTheDocument()
    expect(screen.getByText(/acme is now connected/)).toBeInTheDocument()
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/app/projects/proj-9/integrations/github'), {
      timeout: 3000,
    })
  })

  it('shows progress while the request is in flight', () => {
    vi.mocked(api.apiPost).mockReturnValue(new Promise(() => {}))
    render(<GithubCallbackPage />)
    expect(screen.getByText('Connecting GitHub…')).toBeInTheDocument()
  })

  it('sends a signed-out visitor to log in and back, query intact, without calling the API', () => {
    mockAuth = { user: null, accessToken: null, loading: false }
    render(<GithubCallbackPage />)
    expect(api.apiPost).not.toHaveBeenCalled()
    expect(mockRouter.replace).toHaveBeenCalledWith(
      `/login?next=${encodeURIComponent('/app/integrations/github/callback?' + search)}`,
    )
  })

  it.each(Object.entries(GITHUB_CALLBACK_MESSAGES))('renders a plain message for %s', async (code, message) => {
    failWith(code)
    render(<GithubCallbackPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByText('Could not connect GitHub')).toBeInTheDocument()
  })

  it('names every error code the backend can send', () => {
    expect(Object.keys(GITHUB_CALLBACK_MESSAGES).sort()).toEqual([
      'github_app_not_configured',
      'github_authorization_failed',
      'github_authorization_required',
      'github_installation_in_use',
      'github_installation_not_yours',
      'github_not_editor',
      'github_state_expired',
      'github_state_other_user',
      'github_unavailable',
    ])
  })

  it('falls back to a generic message for an unknown failure', async () => {
    failWith(undefined)
    render(<GithubCallbackPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong connecting GitHub')
  })

  it('does not call the API when GitHub sent no installation or state', async () => {
    search = 'setup_action=install'
    render(<GithubCallbackPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('did not send the details')
    expect(api.apiPost).not.toHaveBeenCalled()
  })

  it('explains an install request that is waiting for the organization owner', async () => {
    search = 'setup_action=request'
    render(<GithubCallbackPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('sent to the GitHub organization owner')
    expect(api.apiPost).not.toHaveBeenCalled()
  })
})
