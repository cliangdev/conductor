import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import type { WorkflowView } from '@/types/workItem'

import { WorkItemCalendarView, type CalendarWorkItem } from './WorkItemCalendarView'

// A deliberately non-engineering, non-marketing Workflow: the calendar must read its statuses and
// its noun straight off the Workflow, with no domain vocabulary of its own.
const VIEW: WorkflowView = {
  slug: 'EDITORIAL',
  noun: 'Story',
  area: 'EDITORIAL',
  defaultView: 'calendar',
  version: 1,
  types: ['FEATURE'],
  statuses: [
    { id: 'DRAFT', label: 'Draft', category: 'open' },
    { id: 'IN_PROGRESS', label: 'In Progress', category: 'in_progress' },
    { id: 'DONE', label: 'Done', category: 'terminal' },
  ],
  transitions: [],
}

function item(overrides: Partial<CalendarWorkItem> & { id: string }): CalendarWorkItem {
  return {
    title: `Story ${overrides.id}`,
    status: 'DRAFT',
    displayId: `ED-${overrides.id}`,
    scheduleTimezone: 'UTC',
    ...overrides,
  }
}

function renderCalendar(issues: CalendarWorkItem[], noun = 'Story') {
  return render(
    <WorkItemCalendarView
      projectId="proj-1"
      area="EDITORIAL"
      noun={noun}
      workflowView={VIEW}
      issues={issues}
    />
  )
}

function day(key: string) {
  return screen.getByTestId(`calendar-day-${key}`)
}

beforeEach(() => {
  // Mid-month, mid-day: the anchor month reads as March 2026 in every timezone the runner might use.
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.setSystemTime(new Date('2026-03-15T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('scheduled items on the grid', () => {
  it('renders each scheduled item on its fire date', () => {
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-05T15:00:00Z' }),
      item({ id: '2', scheduledFor: '2026-03-20T09:30:00Z' }),
    ])

    expect(within(day('2026-03-05')).getByTestId('calendar-chip-1')).toBeInTheDocument()
    expect(within(day('2026-03-20')).getByTestId('calendar-chip-2')).toBeInTheDocument()
    expect(within(day('2026-03-05')).queryByTestId('calendar-chip-2')).not.toBeInTheDocument()
  })

  it('colors a chip from the design-system status ramp for its status category', () => {
    renderCalendar([
      item({ id: '1', status: 'DONE', scheduledFor: '2026-03-05T15:00:00Z' }),
      item({ id: '2', status: 'IN_PROGRESS', scheduledFor: '2026-03-06T15:00:00Z' }),
      item({ id: '3', status: 'DRAFT', scheduledFor: '2026-03-09T15:00:00Z' }),
    ])

    expect(screen.getByTestId('calendar-dot-1').className).toContain('status-done')
    expect(screen.getByTestId('calendar-dot-2').className).toContain('status-progress')
    expect(screen.getByTestId('calendar-dot-3').className).toContain('status-draft')
  })

  it('buckets an item by its own schedule timezone, not the viewer local zone', () => {
    // 2026-03-06T02:00Z is still March 5 in New York — the item was scheduled for the 5th there.
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-06T02:00:00Z', scheduleTimezone: 'America/New_York' }),
    ])

    expect(within(day('2026-03-05')).getByTestId('calendar-chip-1')).toBeInTheDocument()
  })

  it('links a chip to the Work Item detail route', () => {
    renderCalendar([item({ id: '1', displayId: 'ED-42', scheduledFor: '2026-03-05T15:00:00Z' })])

    expect(screen.getByTestId('calendar-chip-1')).toHaveAttribute(
      'href',
      '/app/projects/proj-1/editorial/stories/ED-42'
    )
  })

  it('leaves an item with no scheduledFor off the grid', () => {
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-05T15:00:00Z' }),
      item({ id: '2', scheduledFor: null }),
      item({ id: '3' }),
    ])

    expect(screen.getByTestId('calendar-chip-1')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-chip-2')).not.toBeInTheDocument()
    expect(screen.queryByTestId('calendar-chip-3')).not.toBeInTheDocument()
  })

  it('ignores an unparseable scheduledFor rather than throwing', () => {
    renderCalendar([
      item({ id: '1', scheduledFor: 'not-a-date' }),
      item({ id: '2', scheduledFor: '2026-03-05T15:00:00Z' }),
    ])

    expect(screen.queryByTestId('calendar-chip-1')).not.toBeInTheDocument()
    expect(within(day('2026-03-05')).getByTestId('calendar-chip-2')).toBeInTheDocument()
  })
})

describe('overflow handling', () => {
  const busy: CalendarWorkItem[] = [1, 2, 3, 4, 5].map((n) =>
    item({ id: String(n), scheduledFor: `2026-03-10T0${n}:00:00Z` })
  )

  it('shows an overflow indicator when a day holds more items than fit', () => {
    renderCalendar(busy)
    const cell = day('2026-03-10')

    expect(within(cell).getByTestId('calendar-chip-1')).toBeInTheDocument()
    expect(within(cell).getByTestId('calendar-chip-2')).toBeInTheDocument()
    expect(within(cell).queryByTestId('calendar-chip-3')).not.toBeInTheDocument()
    expect(within(cell).getByTestId('calendar-overflow-2026-03-10')).toHaveTextContent('+3 more')
  })

  it('expands the day when the overflow indicator is clicked', () => {
    renderCalendar(busy)
    const cell = day('2026-03-10')

    fireEvent.click(within(cell).getByTestId('calendar-overflow-2026-03-10'))

    expect(within(cell).getByTestId('calendar-chip-5')).toBeInTheDocument()
    expect(within(cell).queryByTestId('calendar-overflow-2026-03-10')).not.toBeInTheDocument()
  })

  it('shows every chip on a day that fits without overflow', () => {
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-11T01:00:00Z' }),
      item({ id: '2', scheduledFor: '2026-03-11T02:00:00Z' }),
      item({ id: '3', scheduledFor: '2026-03-11T03:00:00Z' }),
    ])
    const cell = day('2026-03-11')

    expect(within(cell).getByTestId('calendar-chip-3')).toBeInTheDocument()
    expect(within(cell).queryByTestId('calendar-overflow-2026-03-11')).not.toBeInTheDocument()
  })
})

describe('month navigation', () => {
  const spread = [
    item({ id: '1', scheduledFor: '2026-02-18T15:00:00Z' }),
    item({ id: '2', scheduledFor: '2026-03-05T15:00:00Z' }),
    item({ id: '3', scheduledFor: '2026-04-07T15:00:00Z' }),
  ]

  it('opens on the current month', () => {
    renderCalendar(spread)
    expect(screen.getByTestId('calendar-month-label')).toHaveTextContent('March 2026')
    expect(screen.getByTestId('calendar-chip-2')).toBeInTheDocument()
  })

  it('moves the grid back a month and re-buckets items', () => {
    renderCalendar(spread)

    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))

    expect(screen.getByTestId('calendar-month-label')).toHaveTextContent('February 2026')
    expect(within(day('2026-02-18')).getByTestId('calendar-chip-1')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-chip-2')).not.toBeInTheDocument()
  })

  it('moves the grid forward a month and re-buckets items', () => {
    renderCalendar(spread)

    fireEvent.click(screen.getByRole('button', { name: 'Next month' }))

    expect(screen.getByTestId('calendar-month-label')).toHaveTextContent('April 2026')
    expect(within(day('2026-04-07')).getByTestId('calendar-chip-3')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-chip-2')).not.toBeInTheDocument()
  })

  it('crosses a year boundary correctly', () => {
    renderCalendar(spread)
    for (let i = 0; i < 10; i++) fireEvent.click(screen.getByRole('button', { name: 'Next month' }))
    expect(screen.getByTestId('calendar-month-label')).toHaveTextContent('January 2027')
  })

  it('returns to the current month via Today', () => {
    renderCalendar(spread)

    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))

    expect(screen.getByTestId('calendar-month-label')).toHaveTextContent('March 2026')
  })
})

describe('empty state', () => {
  it('names the Workflow noun when nothing is scheduled', () => {
    renderCalendar([item({ id: '1', scheduledFor: null })], 'Story')

    expect(screen.getByText(/no scheduled stories/i)).toBeInTheDocument()
    expect(screen.queryByTestId('work-item-calendar-grid')).not.toBeInTheDocument()
  })

  it('keeps the grid when items are scheduled outside the visible month', () => {
    renderCalendar([item({ id: '1', scheduledFor: '2026-07-04T15:00:00Z' })])

    expect(screen.getByTestId('work-item-calendar-grid')).toBeInTheDocument()
    expect(screen.queryByText(/no scheduled stories/i)).not.toBeInTheDocument()
  })
})

describe('links out to where an item ended up', () => {
  it('puts a reachable link on the chip of an item that has one', () => {
    // The gap this closes: a month of chips saying an item is done, with no way to reach the thing.
    renderCalendar([
      item({
        id: '1',
        status: 'DONE',
        scheduledFor: '2026-03-05T15:00:00Z',
        externalLinks: [{ url: 'https://instagram.com/p/live1', type: 'instagram_post', label: 'Acme' }],
      }),
    ])

    const outward = screen.getByRole('link', { name: /Open Acme/ })
    expect(outward).toHaveAttribute('href', 'https://instagram.com/p/live1')
  })

  it('leaves the chip alone when the item has no links', () => {
    renderCalendar([item({ id: '1', status: 'DONE', scheduledFor: '2026-03-05T15:00:00Z' })])

    expect(screen.getAllByRole('link')).toHaveLength(1)
  })

  it('does not nest the outward link inside the chip link', () => {
    // An <a> may not contain another <a>. Nested, React renders it but the HTML parser hoists it out of
    // the server-rendered markup and hydration disagrees with the DOM.
    renderCalendar([
      item({
        id: '1',
        scheduledFor: '2026-03-05T15:00:00Z',
        externalLinks: [{ url: 'https://instagram.com/p/live1', type: 'instagram_post' }],
      }),
    ])

    expect(screen.getByTestId('calendar-chip-1').querySelector('a')).toBeNull()
  })
})

describe('two-line cards', () => {
  const sched = { scheduledFor: '2026-03-05T19:00:00Z' }

  it('clamps the title to two lines rather than truncating to one', () => {
    renderCalendar([item({ id: '1', title: 'A very long story title '.repeat(6), ...sched })])

    const link = screen.getByTestId('calendar-chip-1')
    expect(link).toHaveClass('line-clamp-2')
    expect(link).not.toHaveClass('truncate')
  })

  it('shows the scheduled time in the item zone', () => {
    renderCalendar([item({ id: '1', ...sched })])

    expect(day('2026-03-05')).toHaveTextContent(/7:00\s?PM/)
  })

  it('renders one mark per target, linking the matching link by type prefix', () => {
    renderCalendar([
      item({
        id: '1',
        ...sched,
        publishTargets: [
          { platform: 'INSTAGRAM', state: 'PUBLISHED' },
          { platform: 'tiktok', state: 'PUBLISHED' },
          { platform: 'youtube', state: 'PENDING' },
        ],
        externalLinks: [
          { url: 'https://instagram.com/p/1', type: 'instagram_post' },
          { url: 'https://tiktok.com/v/1', type: 'TikTok_post' },
        ],
      }),
    ])

    expect(screen.getByRole('link', { name: 'Open on Instagram' })).toHaveAttribute('href', 'https://instagram.com/p/1')
    expect(screen.getByRole('link', { name: 'Open on TikTok' })).toHaveAttribute('href', 'https://tiktok.com/v/1')
    // YouTube has a mark but nothing to open yet.
    expect(screen.getAllByRole('img', { name: 'YouTube' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: /YouTube/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('link')).toHaveLength(3)
  })

  it('flags a FAILED target', () => {
    renderCalendar([
      item({
        id: '1',
        ...sched,
        publishTargets: [
          { platform: 'instagram', state: 'FAILED' },
          { platform: 'tiktok', state: 'PUBLISHED' },
        ],
      }),
    ])

    expect(screen.getByTestId('mark-failed-instagram')).toBeInTheDocument()
    expect(screen.queryByTestId('mark-failed-tiktok')).not.toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: 'Instagram failed' }).length).toBeGreaterThan(0)
  })

  it('drops a link that is not a live post from the chip', () => {
    renderCalendar([
      item({
        id: '1',
        ...sched,
        publishTargets: [{ platform: 'instagram', state: 'PUBLISHED' }],
        externalLinks: [
          { url: 'https://instagram.com/p/1', type: 'instagram_post' },
          { url: 'https://github.com/o/r/pull/1', type: 'github_pr', label: 'PR 1' },
        ],
      }),
    ])

    expect(screen.getByRole('link', { name: 'Open on Instagram' })).toBeInTheDocument()
    // Not a live post: an Issue's PR stays on its detail page, off the calendar chip.
    expect(screen.queryByRole('link', { name: /Open PR 1/ })).toBeNull()
  })

  it('never nests an anchor inside another anchor', () => {
    renderCalendar([
      item({
        id: '1',
        ...sched,
        publishTargets: [{ platform: 'instagram', state: 'PUBLISHED' }],
        externalLinks: [{ url: 'https://instagram.com/p/1', type: 'instagram_post' }],
      }),
    ])

    for (const a of document.querySelectorAll('a')) expect(a.querySelector('a')).toBeNull()
  })
})

describe('workflow-agnostic', () => {
  const source = readFileSync(
    resolve(__dirname, 'WorkItemCalendarView.tsx'),
    'utf8'
  )

  it('carries no marketing vocabulary in the component source', () => {
    const banned = [
      /\bposts?\b/i,
      /\bfire time\b/i,
      /\bplatform/i,
      /\bcaption/i,
      /\bmarketing\b/i,
      /\binstagram\b/i,
      /\btiktok\b/i,
      /\byoutube\b/i,
      /\bfacebook\b/i,
      /\blinkedin\b/i,
      /\bpublish/i,
      /\bchannel\b/i,
    ]
    for (const pattern of banned) {
      expect(source, `source must not mention ${pattern}`).not.toMatch(pattern)
    }
  })

  it('reads only the generic scheduling fields off a Work Item', () => {
    renderCalendar([item({ id: '1', scheduledFor: '2026-03-05T15:00:00Z' })], 'Announcement')
    // The noun comes from the caller, never from the component.
    expect(screen.getByTestId('calendar-chip-1')).toBeInTheDocument()
    expect(source).toContain('scheduledFor')
    expect(source).toContain('scheduleTimezone')
  })

  it('falls back to the raw status hue when no Workflow view has loaded', () => {
    render(
      <WorkItemCalendarView
        projectId="proj-1"
        area="EDITORIAL"
        noun="Story"
        issues={[item({ id: '1', status: 'DONE', scheduledFor: '2026-03-05T15:00:00Z' })]}
      />
    )
    expect(screen.getByTestId('calendar-dot-1').className).toContain('status-done')
  })
})

describe('the unscheduled tray beside the grid', () => {
  function grid() {
    return screen.getByTestId('work-item-calendar-grid')
  }

  function tray() {
    return screen.getByTestId('work-item-calendar-tray')
  }

  it('puts an unscheduled non-terminal item in the tray and on no day cell', () => {
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-05T15:00:00Z' }),
      item({ id: '2', scheduledFor: null }),
    ])

    expect(within(tray()).getByTestId('tray-item-2')).toBeInTheDocument()
    expect(within(grid()).queryByTestId('calendar-chip-2')).not.toBeInTheDocument()
  })

  it('keeps a scheduled item on the grid and out of the tray', () => {
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-05T15:00:00Z' }),
      item({ id: '2', scheduledFor: null }),
    ])

    expect(within(day('2026-03-05')).getByTestId('calendar-chip-1')).toBeInTheDocument()
    expect(within(tray()).queryByTestId('tray-item-1')).not.toBeInTheDocument()
  })

  it('leaves a terminal unscheduled item out of both the grid and the tray', () => {
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-05T15:00:00Z' }),
      item({ id: '2', status: 'DONE', scheduledFor: null }),
    ])

    expect(within(grid()).queryByTestId('calendar-chip-2')).not.toBeInTheDocument()
    expect(within(tray()).queryByTestId('tray-item-2')).not.toBeInTheDocument()
  })

  it('places every non-terminal item exactly once across the grid and the tray', () => {
    const issues = [
      item({ id: '1', status: 'DRAFT', scheduledFor: '2026-03-05T15:00:00Z' }),
      item({ id: '2', status: 'IN_PROGRESS', scheduledFor: null }),
      item({ id: '3', status: 'DRAFT' }),
      item({ id: '4', status: 'IN_PROGRESS', scheduledFor: '2026-03-20T09:30:00Z' }),
      item({ id: '5', status: 'DRAFT', scheduledFor: '2026-03-06T02:00:00Z', scheduleTimezone: 'America/New_York' }),
    ]
    renderCalendar(issues)

    for (const issue of issues) {
      const placements =
        screen.queryAllByTestId(`calendar-chip-${issue.id}`).length +
        screen.queryAllByTestId(`tray-item-${issue.id}`).length
      expect(placements, `${issue.id} must be placed exactly once`).toBe(1)
    }
  })

  it('shows the tray empty state when everything is scheduled', () => {
    renderCalendar([item({ id: '1', scheduledFor: '2026-03-05T15:00:00Z' })])

    expect(within(tray()).getByTestId('tray-empty')).toBeInTheDocument()
  })

  it('renders the tray even when nothing at all is scheduled', () => {
    renderCalendar([item({ id: '1', scheduledFor: null })])

    expect(screen.queryByTestId('work-item-calendar-grid')).not.toBeInTheDocument()
    expect(within(tray()).getByTestId('tray-item-1')).toBeInTheDocument()
  })
})

describe('schedule timezone on a chip', () => {
  const VIEWER_ZONE = new Intl.DateTimeFormat().resolvedOptions().timeZone
  // A zone that is never the runner's own, so the "and here is your local time" half is exercised.
  const OTHER_ZONE = VIEWER_ZONE === 'America/Denver' ? 'Pacific/Auckland' : 'America/Denver'

  it('names the schedule timezone the item carries', () => {
    // 16:00Z on 2026-03-05 is 09:00 in America/Denver (MST, before that year's DST change).
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-05T16:00:00Z', scheduleTimezone: 'America/Denver' }),
    ])

    const title = screen.getByTestId('calendar-chip-1').getAttribute('title') ?? ''
    expect(title).toContain('America/Denver')
    expect(title).toContain('9:00')
  })

  it('adds the viewer-local rendering when the two zones differ', () => {
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-05T16:00:00Z', scheduleTimezone: OTHER_ZONE }),
    ])

    const localTime = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: VIEWER_ZONE,
    }).format(new Date('2026-03-05T16:00:00Z'))

    const title = screen.getByTestId('calendar-chip-1').getAttribute('title') ?? ''
    expect(title).toContain(OTHER_ZONE)
    expect(title).toContain(localTime)
  })

  it('falls back to the viewer zone when the item carries none', () => {
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-05T16:00:00Z', scheduleTimezone: null }),
    ])

    expect(screen.getByTestId('calendar-chip-1').getAttribute('title')).toContain(VIEWER_ZONE)
  })

  it('falls back to the viewer zone on an unusable zone id rather than throwing', () => {
    renderCalendar([
      item({ id: '1', scheduledFor: '2026-03-05T16:00:00Z', scheduleTimezone: 'Not/AZone' }),
    ])

    expect(screen.getByTestId('calendar-chip-1').getAttribute('title')).toContain(VIEWER_ZONE)
  })

  it('still names the item and its status in the tooltip', () => {
    renderCalendar([
      item({ id: '1', title: 'A quiet morning', status: 'IN_PROGRESS', scheduledFor: '2026-03-05T16:00:00Z' }),
    ])

    const title = screen.getByTestId('calendar-chip-1').getAttribute('title') ?? ''
    expect(title).toContain('ED-1')
    expect(title).toContain('A quiet morning')
    expect(title).toContain('In Progress')
  })
})

describe('WorkItemCalendarView agenda mode', () => {
  function setViewport(desktop: boolean) {
    window.matchMedia = ((query: string) => ({
      matches: desktop,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
  }

  const FIXTURES: CalendarWorkItem[] = [
    item({ id: 'a', scheduledFor: '2026-03-03T10:00:00Z' }),
    item({ id: 'b', scheduledFor: '2026-03-03T15:00:00Z', status: 'IN_PROGRESS' }),
    item({ id: 'c', scheduledFor: '2026-03-20T09:00:00Z' }),
    item({ id: 'spill', scheduledFor: '2026-04-02T09:00:00Z' }),
    item({ id: 'undated' }),
  ]

  afterEach(() => setViewport(true))

  it('at 375px lists every Post the month view shows for the same range, grouped by day', () => {
    setViewport(true)
    const month = renderCalendar(FIXTURES)
    const monthIds = [...month.container.querySelectorAll('[data-testid^="calendar-chip-"]')]
      .map((el) => el.getAttribute('data-testid')!.replace('calendar-chip-', ''))
      .sort()
    month.unmount()

    setViewport(false)
    const agenda = renderCalendar(FIXTURES)
    const agendaIds = [...agenda.container.querySelectorAll('[data-testid^="agenda-item-"]')]
      .map((el) => el.getAttribute('data-testid')!.replace('agenda-item-', ''))
      .sort()

    expect(monthIds).toEqual(['a', 'b', 'c', 'spill'])
    expect(agendaIds).toEqual(monthIds)
    expect(screen.queryByTestId('work-item-calendar-grid')).toBeNull()
    expect(within(screen.getByTestId('agenda-day-2026-03-03')).getAllByRole('link')).toHaveLength(2)
  })

  it('collapses runs of empty days into one line and keeps month navigation', () => {
    setViewport(false)
    renderCalendar(FIXTURES)
    expect(screen.getByTestId('agenda-gap-2026-03-01')).toHaveTextContent('nothing scheduled')
    fireEvent.click(screen.getByLabelText('Next month'))
    expect(screen.getByTestId('calendar-month-label')).toHaveTextContent(/April/)
  })
})
