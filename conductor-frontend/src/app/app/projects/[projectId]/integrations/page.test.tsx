import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useParams: () => ({ projectId: 'proj-1' }),
}))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'test-token' }),
}))

let mockIsAdmin = true
vi.mock('@/contexts/PermissionsContext', () => ({
  usePermissions: () => ({
    can: (capability: string) => capability !== 'integration.appCredential.manage' || mockIsAdmin,
    loading: false,
  }),
}))

vi.mock('@/components/ui/toast', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}))

vi.mock('@/components/auth/Can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

vi.mock('@/lib/api', () => {
  const apiGet = vi.fn()
  return {
    apiGet,
    apiPost: vi.fn(),
    createConnection: vi.fn(),
    deleteConnection: vi.fn(),
    listIntegrations: (projectId: string, token: string) =>
      apiGet(`/api/v1/projects/${projectId}/integrations`, token),
    apiErrorMessage: (err: unknown, fallback: string) => {
      const detail = (err as { detail?: unknown })?.detail
      return typeof detail === 'string' && detail.trim() ? detail : fallback
    },
  }
})

vi.mock('@/components/ui/modal', () => ({
  Modal: ({ open, children, title, footer }: { open: boolean; children: React.ReactNode; title: string; footer?: React.ReactNode }) =>
    open ? (
      <div data-testid="modal">
        <h2>{title}</h2>
        {children}
        {footer}
      </div>
    ) : null,
}))

import * as api from '@/lib/api'
import IntegrationsPage from './page'

// The real gcp connector is singleInstance: false (routed to its own GcpConnectorPage, not this
// modal — see components/integrations/GcpConnectorPage.tsx). This fixture uses singleInstance:
// true to exercise the generic modal's JSON field support, which is data-driven and applies to
// any future single-instance SERVICE_ACCOUNT connector.
const serviceAccountConnector = {
  connectorId: 'gcp',
  name: 'Google Cloud',
  category: 'Infrastructure',
  authType: 'SERVICE_ACCOUNT' as const,
  capabilities: [],
  singleInstance: true,
  description: 'Run workflow jobs in your own GCP project',
  iconLabel: 'GCP',
  connected: false,
  configFields: [
    {
      key: 'serviceAccountKey',
      label: 'Service Account Key',
      hint: 'Paste your service account JSON key',
      type: 'JSON' as const,
      source: 'USER_INPUT' as const,
      required: true,
      secret: true,
    },
  ],
  connections: [],
}

const VALID_KEY = JSON.stringify({ type: 'service_account', project_id: 'my-project' })

describe('IntegrationsPage — JSON field (gcp connector)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.apiGet).mockResolvedValue([serviceAccountConnector])
  })

  it('renders a textarea for a JSON-typed field and blocks connect on invalid JSON', async () => {
    render(<IntegrationsPage />)

    fireEvent.click(await screen.findByRole('tab', { name: 'Browse' }))
    fireEvent.click(await screen.findByRole('button', { name: /add/i }))

    const modal = await screen.findByTestId('modal')
    const textarea = within(modal).getByPlaceholderText(/paste your service account json key/i)
    expect(textarea.tagName).toBe('TEXTAREA')

    fireEvent.change(textarea, { target: { value: '{not json' } })
    fireEvent.click(within(modal).getByRole('button', { name: /^connect$/i }))

    await waitFor(() => {
      expect(within(modal).getAllByText(/not valid json/i).length).toBeGreaterThan(0)
    })
    expect(api.createConnection).not.toHaveBeenCalled()
  })

  it('submits serviceAccountKey (not apiKey) for a SERVICE_ACCOUNT connector with a valid key', async () => {
    vi.mocked(api.createConnection).mockResolvedValue({
      id: 'conn-1', connectorId: 'gcp', status: 'ACTIVE', authType: 'SERVICE_ACCOUNT',
    })
    render(<IntegrationsPage />)

    fireEvent.click(await screen.findByRole('tab', { name: 'Browse' }))
    fireEvent.click(await screen.findByRole('button', { name: /add/i }))

    const modal = await screen.findByTestId('modal')
    const textarea = within(modal).getByPlaceholderText(/paste your service account json key/i)
    fireEvent.change(textarea, { target: { value: VALID_KEY } })
    fireEvent.click(within(modal).getByRole('button', { name: /^connect$/i }))

    await waitFor(() => {
      expect(api.createConnection).toHaveBeenCalledWith(
        'proj-1',
        'gcp',
        { label: 'Google Cloud', serviceAccountKey: VALID_KEY, configJson: {} },
        'test-token',
      )
    })
  })
})

// ── Browse grid readiness ─────────────────────────────────────────────────────
//
// A single-instance, unconnected OAuth2 connector connects straight from the card. Without a
// platform app credential that consent flow can only fail mid-redirect with a server error naming
// an environment variable, so the card must withhold the affordance instead of offering it.

type AppOwnership = 'DEPLOYMENT_ONLY' | 'WORKSPACE_ONLY' | 'WORKSPACE_OR_DEPLOYMENT'

// One shape per ownership: a hypothetical connector never inherits (WORKSPACE_ONLY; no real
// connector uses it today), Meta publishes through Conductor's own reviewed app and never exposes
// a client id or secret to a workspace (DEPLOYMENT_ONLY), and Search Console can inherit or be overridden (WORKSPACE_OR_DEPLOYMENT).
const CONNECTOR_BY_OWNERSHIP: Record<AppOwnership, { connectorId: string; name: string; iconLabel: string }> = {
  WORKSPACE_ONLY: { connectorId: 'acme', name: 'Acme Connect', iconLabel: 'AC' },
  DEPLOYMENT_ONLY: { connectorId: 'meta', name: 'Meta', iconLabel: 'MT' },
  WORKSPACE_OR_DEPLOYMENT: { connectorId: 'gsc', name: 'Google Search Console', iconLabel: 'GS' },
}

const oauthConnector = (
  appOwnership: AppOwnership,
  credentialSource: 'PROJECT' | 'DEPLOYMENT' | 'NONE' | null
) => {
  const { connectorId, name, iconLabel } = CONNECTOR_BY_OWNERSHIP[appOwnership]
  return {
    connectorId,
    name,
    category: 'Marketing',
    authType: 'OAUTH2' as const,
    capabilities: ['publish'],
    singleInstance: true,
    description: `Publish through ${name}`,
    iconLabel,
    connected: false,
    configFields: [],
    connections: [],
    appCredential:
      credentialSource === null
        ? null
        : {
            connectorId,
            credentialSource,
            configured: credentialSource !== 'NONE',
            // A DEPLOYMENT_ONLY connector never exposes a client id or secret to a workspace, even
            // when configured.
            clientId: credentialSource === 'NONE' || appOwnership === 'DEPLOYMENT_ONLY' ? null : 'app-123',
            clientSecretLast4: credentialSource === 'NONE' || appOwnership === 'DEPLOYMENT_ONLY' ? null : 'cdef',
            missingProperties:
              credentialSource === 'NONE' && appOwnership !== 'WORKSPACE_ONLY'
                ? ['SOME_CLIENT_ID', 'SOME_CLIENT_SECRET']
                : [],
            appOwnership,
            updatedBy: null,
            updatedAt: null,
          },
  }
}

async function openBrowse() {
  render(<IntegrationsPage />)
  fireEvent.click(await screen.findByRole('tab', { name: 'Browse' }))
}

describe('IntegrationsPage — browse grid credential readiness', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('routes a WORKSPACE_ONLY card whose app is not configured to its setup page and says why', async () => {
    vi.mocked(api.apiGet).mockResolvedValue([oauthConnector('WORKSPACE_ONLY', 'NONE')])
    await openBrowse()

    const link = (await screen.findByText('Acme Connect')).closest('a') as HTMLAnchorElement
    expect(link).not.toBeNull()
    expect(link).toHaveAttribute('href', '/app/projects/proj-1/integrations/acme')
    expect(within(link).getByText(/enter this workspace's app credentials/i)).toBeInTheDocument()
    // The label points at the fix, not at a connect action that would fail.
    expect(within(link).getByText('Set up')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /authorize/i })).not.toBeInTheDocument()
  })

  it('routes a DEPLOYMENT_ONLY card whose central app is not configured to its setup page, blaming the deployment', async () => {
    vi.mocked(api.apiGet).mockResolvedValue([oauthConnector('DEPLOYMENT_ONLY', 'NONE')])
    await openBrowse()

    const link = (await screen.findByText('Meta')).closest('a') as HTMLAnchorElement
    expect(link).not.toBeNull()
    expect(link).toHaveAttribute('href', '/app/projects/proj-1/integrations/meta')
    // This is a deployment-side gap, not something a workspace member can fix by entering anything.
    expect(within(link).queryByText(/enter this workspace's app credentials/i)).not.toBeInTheDocument()
    expect(within(link).getByText(/deployment.*hasn't configured/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /authorize/i })).not.toBeInTheDocument()
  })

  it('starts no OAuth flow when a blocked card is clicked: it navigates to the setup page', async () => {
    vi.mocked(api.apiGet).mockResolvedValue([oauthConnector('WORKSPACE_ONLY', 'NONE')])
    await openBrowse()

    // A click on the card body bubbles to whatever wrapper the card rendered — so this fails
    // loudly if the connect affordance is ever restored for an unconfigured connector.
    fireEvent.click(await screen.findByText('Acme Connect'))

    expect(api.apiPost).not.toHaveBeenCalled()
    expect((await screen.findByText('Acme Connect')).closest('a')).toHaveAttribute(
      'href',
      '/app/projects/proj-1/integrations/acme',
    )
  })

  it('leaves a DEPLOYMENT-credentialed OAuth2 card connectable', async () => {
    vi.mocked(api.apiGet).mockResolvedValue([oauthConnector('WORKSPACE_OR_DEPLOYMENT', 'DEPLOYMENT')])
    vi.mocked(api.apiPost).mockResolvedValue({ authorizationUrl: 'https://example.com/consent' })
    await openBrowse()

    fireEvent.click(await screen.findByRole('button', { name: /authorize/i }))

    await waitFor(() => {
      expect(api.apiPost).toHaveBeenCalledWith(
        '/api/v1/projects/proj-1/integrations/gsc/oauth/authorize',
        {},
        'test-token',
      )
    })
  })

  it('leaves a PROJECT-credentialed OAuth2 card connectable', async () => {
    vi.mocked(api.apiGet).mockResolvedValue([oauthConnector('WORKSPACE_ONLY', 'PROJECT')])
    vi.mocked(api.apiPost).mockResolvedValue({ authorizationUrl: 'https://example.com/consent' })
    await openBrowse()

    fireEvent.click(await screen.findByRole('button', { name: /authorize/i }))

    await waitFor(() => expect(api.apiPost).toHaveBeenCalled())
  })

  it('leaves a non-OAuth2 connector — which carries no app credential — untouched', async () => {
    vi.mocked(api.apiGet).mockResolvedValue([serviceAccountConnector])
    await openBrowse()

    const add = await screen.findByRole('button', { name: /add/i })
    expect(add).toBeInTheDocument()
    expect(screen.queryByText(/platform app/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('says nothing about platform apps on a connectable OAuth2 card', async () => {
    vi.mocked(api.apiGet).mockResolvedValue([oauthConnector('WORKSPACE_OR_DEPLOYMENT', 'DEPLOYMENT')])
    await openBrowse()

    await screen.findByRole('button', { name: /authorize/i })
    expect(screen.queryByText(/no platform app is configured/i)).not.toBeInTheDocument()
    expect(screen.queryByText('Set up')).not.toBeInTheDocument()
  })
})

describe('IntegrationsPage — TikTok Production/Sandbox choice', () => {
  const tiktok = (sandboxAvailable: boolean | undefined) => ({
    ...oauthConnector('DEPLOYMENT_ONLY', 'DEPLOYMENT'),
    connectorId: 'tiktok',
    name: 'TikTok',
    appCredential: {
      connectorId: 'tiktok',
      credentialSource: 'DEPLOYMENT' as const,
      configured: true,
      missingProperties: [],
      appOwnership: 'DEPLOYMENT_ONLY' as const,
      sandboxAvailable,
    },
  })
  const URL = '/api/v1/projects/proj-1/integrations/tiktok/oauth/authorize'

  beforeEach(() => {
    vi.clearAllMocks()
    mockIsAdmin = true
    vi.mocked(api.apiPost).mockResolvedValue({ authorizationUrl: '#' })
  })

  it('an admin clicking a sandbox-available TikTok card gets the choice, and Sandbox posts environment=sandbox', async () => {
    vi.mocked(api.apiGet).mockResolvedValue([tiktok(true)])
    await openBrowse()

    fireEvent.click(await screen.findByText('TikTok'))
    expect(api.apiPost).not.toHaveBeenCalled()
    const modal = await screen.findByTestId('modal')
    expect((within(modal).getByLabelText('Production') as HTMLInputElement).checked).toBe(true)
    fireEvent.click(within(modal).getByLabelText('Sandbox'))
    fireEvent.click(within(modal).getByRole('button', { name: 'Authorize' }))

    await waitFor(() =>
      expect(api.apiPost).toHaveBeenCalledWith(URL, { environment: 'sandbox' }, 'test-token'),
    )
  })

  it('the choice modal can be cancelled without starting authorization', async () => {
    vi.mocked(api.apiGet).mockResolvedValue([tiktok(true)])
    await openBrowse()

    fireEvent.click(await screen.findByText('TikTok'))
    fireEvent.click(within(await screen.findByTestId('modal')).getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByTestId('modal')).not.toBeInTheDocument()
    expect(api.apiPost).not.toHaveBeenCalled()
  })

  it('a non-admin clicking the TikTok card posts {} directly and sees no modal', async () => {
    mockIsAdmin = false
    vi.mocked(api.apiGet).mockResolvedValue([tiktok(true)])
    await openBrowse()

    fireEvent.click(await screen.findByText('TikTok'))

    await waitFor(() => expect(api.apiPost).toHaveBeenCalledWith(URL, {}, 'test-token'))
    expect(screen.queryByTestId('modal')).not.toBeInTheDocument()
  })

  it('an admin with sandbox unavailable posts {} directly and sees no modal', async () => {
    vi.mocked(api.apiGet).mockResolvedValue([tiktok(false)])
    await openBrowse()

    fireEvent.click(await screen.findByText('TikTok'))

    await waitFor(() => expect(api.apiPost).toHaveBeenCalledWith(URL, {}, 'test-token'))
    expect(screen.queryByTestId('modal')).not.toBeInTheDocument()
  })
})
