import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'

vi.mock('next/navigation', () => ({
  useParams: () => ({ projectId: 'proj-1' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/app/projects/proj-1/marketing/overview',
  useSearchParams: () => new URLSearchParams(),
}))

import { ChannelCard } from './ChannelCard'
import { MetricChart } from './MetricChart'
import { Sparkline } from './Sparkline'
import { StageChart } from './StageChart'
import { InsightsBestTimes } from '../insights/InsightsBestTimes'
import { insightsResponse } from '../insights/test-fixtures'
import { channel, metric, series } from './test-fixtures'

describe('marketing report layout at 375px (AC-P0-4.5)', () => {
  it('sizes charts to the container width, with no fixed pixel width', () => {
    const m = metric({ series: series([1, 2, 3, 4, 5, 6, 7]) })
    const { container } = render(
      <>
        <MetricChart metric={m} />
        <Sparkline series={m.series} label="Clicks" />
      </>,
    )
    const charts = container.querySelectorAll('[role="img"]')
    expect(charts.length).toBe(2)
    charts.forEach((c) => {
      expect(c.className).toContain('w-full')
      expect(c.className).not.toMatch(/\bw-\[\d+px\]/)
    })
  })

  it('lets a populated channel card shrink inside a grid column', () => {
    const { container } = render(<ChannelCard channel={channel()} projectId="proj-1" canEditTargets={false} onSetTarget={() => {}} />)
    expect(container.querySelector('section')?.className).toContain('min-w-0')
  })

  it('stacks best-times charts full width on a phone and side by side from sm', () => {
    const r = insightsResponse()
    const { container } = render(<InsightsBestTimes byHour={r.byHour} byWeekday={r.byWeekday} />)
    const row = container.querySelector('.flex-col')
    expect(row?.className).toContain('sm:flex-row')
    row?.querySelectorAll(':scope > div').forEach((c) => {
      expect(c.className).toContain('min-w-0')
      expect(c.className).toContain('w-full')
    })
  })

  it('draws stage bars as a percentage of the track', () => {
    const { container } = render(<StageChart metrics={[metric({ metric: 'a', label: 'A', value: 100 }), metric({ metric: 'b', label: 'B', value: 40 })]} />)
    const bars = container.querySelectorAll<HTMLElement>('div[style]')
    bars.forEach((b) => expect(b.style.width).toMatch(/%$/))
  })
})
