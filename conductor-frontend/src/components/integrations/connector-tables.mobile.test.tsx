import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => false }))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 'tok' }) }))
vi.mock('@/contexts/PermissionsContext', () => ({
  useCan: () => true,
  usePermissions: () => ({ role: 'ADMIN', loading: false, can: () => true, refresh: () => {} }),
}))
vi.mock('@/components/ui/toast', () => ({
  useToast: () => ({ showToast: vi.fn() }),
  toastError: vi.fn(),
}))
vi.mock('./ConnectorCatalogContext', () => ({
  useConnectorCatalogItem: () => ({ item: null, refresh: vi.fn() }),
}))
vi.mock('recharts', () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  const Null = () => null
  return {
    LineChart: Pass, AreaChart: Pass, BarChart: Pass, ResponsiveContainer: Pass,
    Line: Null, Area: Null, Bar: Null, XAxis: Null, YAxis: Null, Tooltip: Null, CartesianGrid: Null,
  }
})
vi.mock('@/lib/api', () => ({
  listConnections: vi.fn(),
  fetchConnectionData: vi.fn(),
  listConnectionWebhookEvents: vi.fn(),
  listIntegrationTools: vi.fn(),
  patchConnection: vi.fn(),
  createConnection: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import * as api from '@/lib/api'
import AppleSearchAdsConnectorPage from './AppleSearchAdsConnectorPage'
import GcpBillingConnectorPage from './GcpBillingConnectorPage'
import GitHubConnectorPage from './GitHubConnectorPage'
import GscConnectorPage from './GscConnectorPage'
import PostHogConnectorPage from './PostHogConnectorPage'
import WorkflowToolsPanel from './WorkflowToolsPanel'

function dataResponse(connectorId: string, data: Record<string, unknown>) {
  return {
    connectionId: 'c1', connectorId, data, healthStatus: 'HEALTHY',
    fetchedAt: '2026-10-25T00:00:00Z', isStale: false,
  }
}

function expectCardsNoTable(container: HTMLElement) {
  expect(container.querySelector('table')).not.toBeInTheDocument()
  return screen.getAllByTestId('responsive-card')
}

describe('integration tables below md', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.mocked(api.listConnections).mockResolvedValue([{ id: 'c1', status: 'ACTIVE', healthStatus: 'HEALTHY', config: {} }] as never)
  })

  it('AppleSearchAds keyword and search-term tables become cards', async () => {
    vi.mocked(api.fetchConnectionData).mockResolvedValue(dataResponse('apple-search-ads', {
      topKeywords: [{ keyword: 'recipe app', newDownloads: 12, localSpend: 5, avgCPA: 0.4 }],
      topSearchTerms: [{ searchTerm: 'meal plan', newDownloads: 3, taps: 9, conversionRate: 33.3 }],
    }) as never)
    const { container } = render(<AppleSearchAdsConnectorPage projectId="p1" />)
    await screen.findByText('recipe app')
    const cards = expectCardsNoTable(container)
    expect(cards).toHaveLength(2)
    expect(within(cards[0]).getByText('Downloads')).toBeInTheDocument()
    expect(within(cards[1]).getByText('meal plan')).toBeInTheDocument()
  })

  it('GcpBilling service table becomes cards', async () => {
    vi.mocked(api.fetchConnectionData).mockResolvedValue(dataResponse('gcp-billing', {
      services: [{ service: 'Cloud Run', cost: 12.5, currency: 'USD' }], totalCost: 12.5,
    }) as never)
    const { container } = render(<GcpBillingConnectorPage projectId="p1" />)
    await screen.findByText('Cloud Run')
    const cards = expectCardsNoTable(container)
    expect(within(cards[0]).getByText('Cost')).toBeInTheDocument()
    expect(within(cards[0]).getByText('100.0%')).toBeInTheDocument()
  })

  it('Gsc queries and pages tables become cards', async () => {
    vi.mocked(api.fetchConnectionData).mockResolvedValue(dataResponse('gsc', {
      topQueries: [{ query: 'rexipe', clicks: 4, impressions: 40, ctr: 0.1, position: 3.2 }],
      topPages: [{ page: '/pricing', clicks: 2, impressions: 20 }],
    }) as never)
    const { container } = render(<GscConnectorPage projectId="p1" />)
    await screen.findByText('rexipe')
    const cards = expectCardsNoTable(container)
    expect(within(cards[0]).getByText('Pos.')).toBeInTheDocument()
    expect(screen.getByText('/pricing')).toBeInTheDocument()
  })

  it('PostHog top pages and sources tables become cards', async () => {
    vi.mocked(api.fetchConnectionData).mockResolvedValue(dataResponse('posthog', {
      total: 1, series: [],
      topPages: [{ path: '/home', visitors: 5, pageviews: 8 }],
      topSources: [{ source: 'google', visitors: 3 }],
    }) as never)
    const { container } = render(<PostHogConnectorPage projectId="p1" />)
    await screen.findByText('/home')
    const cards = expectCardsNoTable(container)
    expect(cards).toHaveLength(2)
    expect(within(cards[1]).getByText('google')).toBeInTheDocument()
  })

  it('GitHub webhook events table becomes cards with the status chip', async () => {
    vi.mocked(api.listConnectionWebhookEvents).mockResolvedValue([
      { id: 'e1', eventType: 'push', status: 'PROCESSED', receivedAt: '2026-10-25T00:00:00Z' },
    ] as never)
    const { container } = render(<GitHubConnectorPage projectId="p1" />)
    await screen.findByText('push')
    const cards = expectCardsNoTable(container)
    expect(within(cards[0]).getByText('PROCESSED')).toBeInTheDocument()
    expect(within(cards[0]).getByText('Details')).toBeInTheDocument()
  })

  it('WorkflowToolsPanel parameter table becomes cards', async () => {
    vi.mocked(api.listIntegrationTools).mockResolvedValue([{
      connectionId: 'c1', connectorId: 'posthog', displayLabel: 'PostHog', capabilities: [],
      toolMetadata: {
        description: 'Reads events',
        operations: [{ id: 'read', description: 'Read', params: { window: 'Days back' }, outputShape: {}, outputKeys: [] }],
      },
    }] as never)
    const { container } = render(<WorkflowToolsPanel projectId="p1" connectorId="posthog" />)
    await screen.findByText('window')
    const cards = expectCardsNoTable(container)
    expect(within(cards[0]).getByText('Days back')).toBeInTheDocument()
  })
})
