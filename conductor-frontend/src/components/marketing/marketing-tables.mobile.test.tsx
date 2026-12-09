import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => false }))
vi.mock('@/contexts/PermissionsContext', () => ({
  useCan: () => true,
  usePermissions: () => ({ role: 'CREATOR', loading: false, can: () => true, refresh: vi.fn() }),
}))
vi.mock('@/components/ui/toast', () => ({ toastSuccess: vi.fn(), toastError: vi.fn() }))
vi.mock('@/lib/api', () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import * as api from '@/lib/api'
import { InsightsPostList } from './insights/InsightsPostList'
import { TopCreativesList } from './insights/TopCreativesList'
import { InsightsGroupTable } from './insights/InsightsGroupTable'
import { DimensionTable } from './overview/DimensionTable'
import { PostPerformanceCard } from './PostPerformanceCard'
import { CreativePerformancePanel } from './creatives/CreativePerformancePanel'
import * as creativeTypes from './creatives/types'

vi.mock('./creatives/types', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./creatives/types')>()),
  getCreativePerformance: vi.fn(),
  listCreativeExperiments: vi.fn(),
}))

describe('marketing tables below md', () => {
  beforeEach(() => vi.clearAllMocks())

  it('InsightsPostList renders posts as cards with the permalink action visible', () => {
    const { container } = render(
      <InsightsPostList
        title="Top posts"
        hrefFor={() => null}
        posts={[{ workItemId: 'w1', title: 'Launch reel', targetId: 't1', platform: 'tiktok', format: 'reel', views: 1200, engagementRate: 0.05, permalink: 'https://example.com/p', observedAt: '2026-01-01T00:00:00Z' }]}
      />,
    )
    expect(container.querySelector('table')).not.toBeInTheDocument()
    const card = screen.getByTestId('responsive-card')
    expect(within(card).getByText('Launch reel')).toBeInTheDocument()
    expect(within(card).getByText('Views')).toBeInTheDocument()
    expect(within(card).getByRole('link', { name: 'Open on the platform' })).toBeInTheDocument()
  })

  it('TopCreativesList renders creatives as cards', () => {
    const { container } = render(
      <TopCreativesList
        hrefFor={() => '/c/12a'}
        creatives={[{ creativeId: 'c1', label: '12a', headline: 'Hook', posts: 2, views: 900, engagementRate: 0.1, avgViewPct: 0.4 } as never]}
      />,
    )
    expect(container.querySelector('table')).not.toBeInTheDocument()
    const card = screen.getByTestId('responsive-card')
    expect(within(card).getByRole('link', { name: '12a' })).toBeInTheDocument()
    expect(within(card).getByText('Avg view %')).toBeInTheDocument()
  })

  it('InsightsGroupTable (scroll) keeps the table in a contained scroller', () => {
    const { container } = render(
      <InsightsGroupTable
        title="By platform"
        rowKind="format"
        emptyMessage="none"
        groups={[{ key: 'reel', posts: 2, views: 100, likes: 1, comments: 0, shares: 0, saves: 0, engagementRate: 0.1 }]}
      />,
    )
    const table = container.querySelector('table') as HTMLElement
    expect(table).toBeInTheDocument()
    expect(table.closest('.overflow-x-auto.max-w-full')).not.toBeNull()
    expect(screen.queryByTestId('responsive-card')).not.toBeInTheDocument()
  })

  it('DimensionTable (scroll) keeps sortable headers in a contained scroller', () => {
    const { container } = render(
      <DimensionTable
        dimension={{
          key: 'k', label: 'Referrers',
          columns: [{ key: 'v', label: 'Visits', unit: 'count' } as never],
          rows: [{ key: 'a', label: 'google', values: [3] }],
        }}
      />,
    )
    const table = container.querySelector('table') as HTMLElement
    expect(table.closest('.overflow-x-auto.max-w-full')).not.toBeNull()
    expect(screen.getByRole('button', { name: /Visits/ })).toBeInTheDocument()
  })

  it('PostPerformanceCard (scroll) keeps the metrics table in a contained scroller', async () => {
    vi.mocked(api.apiGet).mockResolvedValue({
      targets: [{ targetId: 't1', platform: 'tiktok', latest: { views: 10, observedAt: '2026-01-01T00:00:00Z' } }],
    } as never)
    const { container } = render(
      <PostPerformanceCard projectId="p" workItemId="w" token="t" status="PUBLISHED" />,
    )
    await screen.findByText('Destination')
    const table = container.querySelector('table') as HTMLElement
    expect(table.closest('.overflow-x-auto.max-w-full')).not.toBeNull()
  })

  it('CreativePerformancePanel (scroll) keeps the variant table in a contained scroller', async () => {
    vi.mocked(creativeTypes.getCreativePerformance).mockResolvedValue({
      creativeId: 'c1',
      family: [{ creativeId: 'c1', label: '12a', headline: 'Hook', posts: 1, views: 10, engagementRate: 0.1, avgViewPct: null, views72h: 5, byPlatform: [] }],
    } as never)
    vi.mocked(creativeTypes.listCreativeExperiments).mockResolvedValue([] as never)
    const { container } = render(<CreativePerformancePanel projectId="p" creativeId="c1" token="t" />)
    await screen.findByText('Variant')
    const table = container.querySelector('table') as HTMLElement
    expect(table.closest('.overflow-x-auto.max-w-full')).not.toBeNull()
  })

  it('CreativePerformancePanel renders experiment variants as cards with the winner marked', async () => {
    vi.mocked(creativeTypes.getCreativePerformance).mockResolvedValue({
      creativeId: 'c1',
      family: [{ creativeId: 'c1', label: '12a', headline: 'Hook', posts: 1, views: 10, engagementRate: 0.1, avgViewPct: null, views72h: 5, byPlatform: [] }],
    } as never)
    vi.mocked(creativeTypes.listCreativeExperiments).mockResolvedValue([{
      id: 'e1', projectId: 'p', parentCreativeId: 'c1', metric: 'views', windowHours: 72, state: 'DECIDED',
      winnerCreativeId: 'c1', decidedAt: null, winnerLineConfirmedAt: null, winnerLineConfirmedBy: null,
      createdBy: 'u', createdAt: '2026-09-01T00:00:00Z',
      summary: { reason: 'winner', variants: [{ creativeId: 'c1', label: '12a', headline: 'Hook', hasData: true, views: 10, engagementRate: null, avgViewPct: null }] },
    }] as never)
    render(<CreativePerformancePanel projectId="p" creativeId="c1" token="t" />)
    await screen.findByText(/Winner/)
    const card = screen.getAllByTestId('responsive-card').find((c) => within(c).queryByText(/Winner/))
    expect(card).toBeDefined()
    expect(within(card as HTMLElement).getByText('Headline')).toBeInTheDocument()
  })
})
