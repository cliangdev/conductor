import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within, fireEvent, act, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { WorkflowView } from '@/types/workItem'

const push = vi.fn()
const replace = vi.fn()
let searchParamsValue = new URLSearchParams()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace }),
  usePathname: () => '/app/projects/proj-1/engineering/issues',
  useSearchParams: () => searchParamsValue,
}))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'user-1' } }),
}))

const { toastErrorSpy } = vi.hoisted(() => ({ toastErrorSpy: vi.fn() }))
vi.mock('@/components/ui/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/toast')>()
  return { ...actual, toastError: toastErrorSpy }
})

interface MockIssue {
  id: string
  title: string
  type: string
  status: string
  updatedAt: string
  createdAt: string
  displayId: string
  unresolvedCommentCount?: number
  assignee?: { userId: string; name: string; avatarUrl?: string | null } | null
  scheduledFor?: string | null
  scheduleTimezone?: string | null
  tags?: string[]
  externalLinks?: { url: string; type: string }[]
  priority?: 'P0' | 'P1' | 'P2' | 'P3' | null
  dueOn?: string | null
  milestoneId?: string | null
  milestoneName?: string | null
  childCount?: number
  signals?: { blocked: boolean; blockedBy: []; ready: boolean; stale: boolean; needsInput: boolean }
}

let issues: MockIssue[] = []
const listUrls: string[] = []
const apiPatch = vi.fn().mockResolvedValue(undefined)
const apiPost = vi.fn().mockResolvedValue(undefined)
const apiDelete = vi.fn().mockResolvedValue(undefined)
const transitionCalls: string[] = []

const MEMBERS = [
  { userId: 'user-1', name: 'Ada Admin', email: 'ada@x.com', role: 'ADMIN' },
  { userId: 'user-2', name: 'Rita Reviewer', email: 'rita@x.com', role: 'REVIEWER' },
]

const TRANSITIONS: Record<string, { toStatus: string; label: string }[]> = {
  DRAFT: [{ toStatus: 'IN_PROGRESS', label: 'Start' }],
  IN_PROGRESS: [{ toStatus: 'DONE', label: 'Finish' }],
  DONE: [],
}

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    if (url.includes('/work-items?workflow=')) {
      listUrls.push(url)
      return Promise.resolve(issues)
    }
    if (url.includes('/members')) return Promise.resolve(MEMBERS)
    if (url.includes('/available-transitions')) {
      transitionCalls.push(url)
      const issueId = url.match(/work-items\/([^/]+)\/available-transitions/)?.[1]
      const issue = issues.find((i) => i.id === issueId)
      return Promise.resolve({ workflow: 'ENGINEERING', currentStatus: issue?.status, transitions: TRANSITIONS[issue?.status ?? ''] ?? [] })
    }
    if (url.includes('/reviewers')) return Promise.resolve([])
    return Promise.resolve([])
  },
  apiPost: (...args: unknown[]) => apiPost(...args),
  apiPatch: (...args: unknown[]) => apiPatch(...args),
  apiDelete: (...args: unknown[]) => apiDelete(...args),
  apiErrorMessage: (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback),
}))

const BASE_VIEW: WorkflowView = {
  slug: 'ENGINEERING',
  noun: 'Issue',
  area: 'ENGINEERING',
  defaultView: 'list',
  version: 1,
  types: ['PRD', 'TASK'],
  statuses: [
    { id: 'DRAFT', label: 'Draft', category: 'open' },
    { id: 'IN_PROGRESS', label: 'In Progress', category: 'in_progress' },
    { id: 'DONE', label: 'Done', category: 'terminal' },
  ],
  transitions: [],
}

// Mutable so a test can exercise a Workflow that declares a different `default_view`; reset per test.
let VIEW: WorkflowView = BASE_VIEW
let SETTLED = true
let FRESH = true

vi.mock('@/lib/workflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workflows')>()
  return { ...actual, useWorkflowView: () => VIEW, useWorkflowViewSettled: () => ({ view: VIEW, settled: SETTLED, fresh: SETTLED && FRESH }) }
})

import { WorkItemListView } from './WorkItemListView'

function baseIssues(): MockIssue[] {
  return [
    {
      id: 'i1',
      title: 'Zeta task',
      type: 'TASK',
      status: 'DRAFT',
      updatedAt: '2026-01-05T00:00:00Z',
      createdAt: '2026-01-01T00:00:00Z',
      displayId: 'COND-1',
      scheduledFor: '2026-03-04T15:00:00Z',
      scheduleTimezone: 'UTC',
    },
    {
      id: 'i2',
      title: 'Alpha prd',
      type: 'PRD',
      status: 'DRAFT',
      updatedAt: '2026-01-01T00:00:00Z',
      createdAt: '2026-01-05T00:00:00Z',
      displayId: 'COND-2',
    },
    {
      id: 'i3',
      title: 'Gamma task',
      type: 'TASK',
      status: 'IN_PROGRESS',
      updatedAt: '2026-01-03T00:00:00Z',
      createdAt: '2026-01-03T00:00:00Z',
      displayId: 'COND-3',
    },
    {
      id: 'i4',
      title: 'Delta prd',
      type: 'PRD',
      status: 'DONE',
      updatedAt: '2026-01-02T00:00:00Z',
      createdAt: '2026-01-02T00:00:00Z',
      displayId: 'COND-4',
    },
  ]
}

async function renderList() {
  render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)
  await waitFor(() => expect(screen.getAllByText('Zeta task').length).toBeGreaterThan(0))
}

/** The desktop grouped-row list container — a plain div (no more fake role="listbox"). */
function rowList() {
  return screen.getByTestId('work-item-list')
}

/** The wrapping row element for a given Work Item id — ancestor of both its link and its mutation controls. */
function rowFor(id: string) {
  return document.getElementById(`wi-row-${id}`)!
}

/** Rows no longer carry their own `id` (only the id+title span is a real `<a>`) — resolve it via the wrapping row element instead. */
function rowIdOf(link: Element): string | null {
  return link.closest('[id^="wi-row-"]')?.id ?? null
}

beforeEach(() => {
  vi.clearAllMocks()
  transitionCalls.length = 0
  localStorage.clear()
  issues = baseIssues()
  searchParamsValue = new URLSearchParams()
  VIEW = BASE_VIEW
  SETTLED = true
  FRESH = true
})

describe('lazy status moves', () => {
  it('makes no available-transitions calls on render, and one when a row status menu opens', async () => {
    await renderList()
    // Let any effect-driven fetch settle before asserting there were none.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(transitionCalls).toHaveLength(0)

    const trigger = within(rowFor('i1')).getByRole('button', { name: /Change status \(currently Draft\)/ })
    await userEvent.click(trigger)

    expect(await screen.findByText('Start')).toBeInTheDocument()
    expect(transitionCalls).toHaveLength(1)
    expect(transitionCalls[0]).toContain('/work-items/i1/available-transitions')
  })

  it('reads only the opened row, offering the moves for that row status', async () => {
    issues = baseIssues().map((i) => ({ ...i, status: 'IN_PROGRESS' }))
    await renderList()
    await userEvent.click(within(rowFor('i1')).getByRole('button', { name: /Change status \(currently In Progress\)/ }))
    expect(await screen.findByText('Finish')).toBeInTheDocument()
    expect(transitionCalls).toHaveLength(1)
  })
})

describe('WorkItemListView links', () => {
  it('links each Work Item to the workflow-scoped displayId route', async () => {
    await renderList()
    const links = screen.getAllByRole('link')
    const itemLink = links.find((l) => l.getAttribute('href') === '/app/projects/proj-1/engineering/issues/COND-1')
    expect(itemLink).toBeDefined()
  })

  it('renders an area breadcrumb sourced from the Workflow view', async () => {
    await renderList()
    expect(await screen.findByText('Engineering')).toBeInTheDocument()
  })
})

describe('grouping + sorting', () => {
  it('groups rows by workflow status, in workflow order, with per-group counts', async () => {
    await renderList()
    const box = rowList()
    // Active tab (default) shows open + in_progress categories: Draft (2), In Progress (1). Done is hidden.
    const draftGroup = within(box).getByTestId('group-DRAFT')
    const progressGroup = within(box).getByTestId('group-IN_PROGRESS')
    expect(within(draftGroup).getByTestId('group-count-DRAFT')).toHaveTextContent('2')
    expect(within(progressGroup).getByTestId('group-count-IN_PROGRESS')).toHaveTextContent('1')
    expect(within(box).queryByTestId('group-DONE')).not.toBeInTheDocument()

    // Workflow order: Draft's group precedes In Progress's group in the DOM.
    const groups = within(box).getAllByTestId(/^group-(DRAFT|IN_PROGRESS)$/)
    expect(groups.map((g) => g.getAttribute('data-testid'))).toEqual(['group-DRAFT', 'group-IN_PROGRESS'])
  })

  it('sorts within a group by Updated (desc) by default, and re-sorts on Title', async () => {
    await renderList()
    const box = rowList()
    const draftGroup = within(box).getByTestId('group-DRAFT')

    // Default "Updated" desc: Zeta (updated 01-05) before Alpha (updated 01-01).
    let rows = within(draftGroup).getAllByRole('link')
    expect(rows.map(rowIdOf)).toEqual(['wi-row-i1', 'wi-row-i2'])

    const sortSelect = screen.getByLabelText('Sort:')
    fireEvent.change(sortSelect, { target: { value: 'title' } })

    // Title asc: "Alpha prd" before "Zeta task".
    rows = within(draftGroup).getAllByRole('link')
    expect(rows.map(rowIdOf)).toEqual(['wi-row-i2', 'wi-row-i1'])
  })
})

describe('tab counts + filtering', () => {
  it('computes Active/Done/All tab counts from status category', async () => {
    await renderList()
    const tablist = screen.getByRole('tablist', { name: 'Issues view' })
    expect(within(tablist).getByRole('tab', { name: /Active/ })).toHaveTextContent('3')
    expect(within(tablist).getByRole('tab', { name: /Done/ })).toHaveTextContent('1')
    expect(within(tablist).getByRole('tab', { name: /All/ })).toHaveTextContent('4')
  })

  it('adds and removes a Type filter pill', async () => {
    const user = userEvent.setup()
    await renderList()
    const box = rowList()
    expect(within(box).getAllByRole('link')).toHaveLength(3) // Draft(2) + In Progress(1) in Active tab

    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.click(await screen.findByRole('menuitem', { name: 'TASK' }))

    await waitFor(() => expect(within(box).getAllByRole('link')).toHaveLength(2)) // Zeta + Gamma are TASK

    await user.click(screen.getByRole('button', { name: /Remove type filter/ }))
    await waitFor(() => expect(within(box).getAllByRole('link')).toHaveLength(3))
  })

  it('shows a filtered-empty state with a Clear filters affordance', async () => {
    const user = userEvent.setup()
    await renderList()
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.click(await screen.findByRole('menuitem', { name: 'PRD' }))
    // Alpha (PRD) is the only Draft/Active PRD — add Status: Draft too isn't needed; instead pick a
    // combination with zero matches: Type PRD + Status In Progress.
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.click(await screen.findByRole('menuitem', { name: 'In Progress' }))

    expect(await screen.findByText('No issues match the current filters')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear filters' }))
    await waitFor(() => expect(within(rowList()).getAllByRole('link')).toHaveLength(3))
  })

  it('resets a stale status pill when switching tabs (Draft doesn\'t survive onto Done)', async () => {
    // Tab clicks call router.replace() to change the `?view=` param, which in this test harness is a
    // bare mock that doesn't feed back into useSearchParams() — so drive the "navigation" directly by
    // updating searchParamsValue and re-rendering, same as a real URL change would.
    const user = userEvent.setup()
    const { rerender } = render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)
    await waitFor(() => expect(screen.getAllByText('Zeta task').length).toBeGreaterThan(0))

    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Draft' }))
    expect(within(rowList()).getAllByRole('link')).toHaveLength(2)

    searchParamsValue = new URLSearchParams('view=done')
    rerender(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)

    // The Draft pill is gone (it isn't a valid status on the Done tab) and Delta (Done) shows.
    expect(screen.queryByText('Status:')).not.toBeInTheDocument()
    await waitFor(() => expect(within(rowList()).getAllByRole('link')).toHaveLength(1))
    expect(within(rowList()).getByText('Delta prd')).toBeInTheDocument()
  })
})

describe('mutations', () => {
  it('changes a row status via the status ring menu', async () => {
    const user = userEvent.setup()
    await renderList()
    const row = rowFor('i1')
    const ringButton = await within(row).findByRole('button', { name: /Change status/ })
    await user.click(ringButton)
    await user.click(await screen.findByRole('menuitem', { name: 'Start' }))

    expect(apiPatch).toHaveBeenCalledWith(
      '/api/v2/projects/proj-1/work-items/i1',
      { status: 'IN_PROGRESS' },
      'token'
    )
  })

  it('reassigns a row via the assignee menu', async () => {
    const user = userEvent.setup()
    await renderList()
    const row = rowFor('i1')
    const assignButton = within(row).getByRole('button', { name: 'Assign' })
    await user.click(assignButton)
    await user.click(await screen.findByText('Ada Admin'))

    expect(apiPatch).toHaveBeenCalledWith(
      '/api/v2/projects/proj-1/work-items/i1',
      { assigneeId: 'user-1' },
      'token'
    )
  })
})

describe('keyboard nav + bulk actions', () => {
  it('J/K moves real DOM focus between row links, X toggles selection for the focused row, Escape clears', async () => {
    await renderList()
    const box = rowList()
    const firstLink = within(box).getAllByRole('link')[0]

    // Tab would land here via roving tabIndex (it defaults to the first row) — simulate that directly.
    act(() => firstLink.focus())
    expect(rowFor('i1')).toContainElement(document.activeElement as HTMLElement)

    fireEvent.keyDown(document.activeElement as Element, { key: 'j' })
    expect(rowFor('i2')).toContainElement(document.activeElement as HTMLElement)

    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    expect(rowFor('i2')).toHaveAttribute('data-selected', 'true')

    fireEvent.keyDown(document.activeElement as Element, { key: 'k' })
    expect(rowFor('i1')).toContainElement(document.activeElement as HTMLElement)

    // Enter needs no JS handling anymore — the row is a real <a href>, so there's no router.push
    // duplication left to assert; just confirm the focused link points at the right Work Item.
    expect(document.activeElement).toHaveAttribute('href', '/app/projects/proj-1/engineering/issues/COND-1')

    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    expect(rowFor('i2')).not.toHaveAttribute('data-selected')
  })

  it('S opens the focused row\'s status menu (regression: Radix opens on pointerdown, a plain .click() no-ops)', async () => {
    await renderList()
    const box = rowList()
    const firstLink = within(box).getAllByRole('link')[0]
    act(() => firstLink.focus())

    fireEvent.keyDown(document.activeElement as Element, { key: 's' })

    expect(await screen.findByRole('menuitem', { name: 'Start' })).toBeInTheDocument()
  })

  it('A opens the focused row\'s assignee menu (same pointerdown-vs-click regression as S)', async () => {
    await renderList()
    const box = rowList()
    const firstLink = within(box).getAllByRole('link')[0]
    act(() => firstLink.focus())

    fireEvent.keyDown(document.activeElement as Element, { key: 'a' })

    expect(await screen.findByText('Ada Admin')).toBeInTheDocument()
  })

  it('bulk-changes status for every selected row and refetches', async () => {
    const user = userEvent.setup()
    await renderList()
    const box = rowList()
    const firstLink = within(box).getAllByRole('link')[0]
    act(() => firstLink.focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'j' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })

    expect(await screen.findByText('2 selected')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Change status' }))
    await user.click(await screen.findByRole('menuitem', { name: 'In Progress' }))

    await waitFor(() => {
      expect(apiPatch).toHaveBeenCalledWith('/api/v2/projects/proj-1/work-items/i1', { status: 'IN_PROGRESS' }, 'token')
      expect(apiPatch).toHaveBeenCalledWith('/api/v2/projects/proj-1/work-items/i2', { status: 'IN_PROGRESS' }, 'token')
    })
    // Selection clears and the bulk bar disappears once the mutation completes.
    await waitFor(() => expect(screen.queryByText('2 selected')).not.toBeInTheDocument())
  })

  it('skips rows already at the target status instead of re-submitting them', async () => {
    const user = userEvent.setup()
    await renderList()
    const box = rowList()
    const firstLink = within(box).getAllByRole('link')[0]
    act(() => firstLink.focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' }) // select i1 (DRAFT)
    fireEvent.keyDown(document.activeElement as Element, { key: 'j' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'j' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' }) // also select i3 (IN_PROGRESS)

    await user.click(await screen.findByText('2 selected'))
    await user.click(screen.getByRole('button', { name: 'Change status' }))
    await user.click(await screen.findByRole('menuitem', { name: 'In Progress' }))

    await waitFor(() => expect(apiPatch).toHaveBeenCalledTimes(1))
    expect(apiPatch).toHaveBeenCalledWith('/api/v2/projects/proj-1/work-items/i1', { status: 'IN_PROGRESS' }, 'token')
  })

  it('shows one toastError when a bulk mutation partially fails, keeping only the failed row selected', async () => {
    apiPatch.mockImplementationOnce(() => Promise.reject(new Error('nope'))).mockResolvedValueOnce(undefined)
    const user = userEvent.setup()
    await renderList()
    const box = rowList()
    const firstLink = within(box).getAllByRole('link')[0]
    act(() => firstLink.focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'j' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })

    await user.click(await screen.findByRole('button', { name: 'Change status' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Done' }))

    await waitFor(() => expect(toastErrorSpy).toHaveBeenCalledTimes(1))
    // i1's PATCH was the first (rejected) call; i2's the second (resolved) — only i1 stays selected.
    await waitFor(() => expect(rowFor('i1')).toHaveAttribute('data-selected', 'true'))
    expect(rowFor('i2')).not.toHaveAttribute('data-selected')
  })

  it('gates selection and the bulk bar off entirely for REVIEWERs', async () => {
    const currentUserAsReviewer = { ...MEMBERS[0], role: 'REVIEWER' }
    const originalMembers = [...MEMBERS]
    MEMBERS.splice(0, MEMBERS.length, currentUserAsReviewer, MEMBERS[1])
    try {
      await renderList()
      const box = rowList()
      const firstLink = within(box).getAllByRole('link')[0]
      act(() => firstLink.focus())
      fireEvent.keyDown(document.activeElement as Element, { key: 'x' })

      expect(rowFor('i1')).not.toHaveAttribute('data-selected')
      expect(screen.queryByText('1 selected')).not.toBeInTheDocument()
    } finally {
      MEMBERS.splice(0, MEMBERS.length, ...originalMembers)
    }
  })

  async function selectWithX(me: Record<string, unknown>) {
    const originalMembers = [...MEMBERS]
    MEMBERS.splice(0, MEMBERS.length, me as (typeof MEMBERS)[number], MEMBERS[1])
    try {
      await renderList()
      const firstLink = within(rowList()).getAllByRole('link')[0]
      act(() => firstLink.focus())
      fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
      return () => rowFor('i1').getAttribute('data-selected')
    } finally {
      MEMBERS.splice(0, MEMBERS.length, ...originalMembers)
    }
  }

  it('lets a member holding {Editor, Reviewer} select rows', async () => {
    const selected = await selectWithX({ ...MEMBERS[0], role: 'CREATOR', roles: ['CREATOR', 'REVIEWER'] })
    expect(selected()).toBe('true')
  })

  it('offers a Viewer no New button, and an Editor one', async () => {
    const originalMembers = [...MEMBERS]
    try {
      MEMBERS.splice(0, MEMBERS.length, { ...MEMBERS[0], role: 'REVIEWER', roles: [] } as (typeof MEMBERS)[number], MEMBERS[1])
      await renderList()
      expect(screen.queryByRole('button', { name: /new issue/i })).not.toBeInTheDocument()
      cleanup()
      MEMBERS.splice(0, MEMBERS.length, { ...originalMembers[0], role: 'CREATOR', roles: ['CREATOR'] } as (typeof MEMBERS)[number], originalMembers[1])
      await renderList()
      expect(await screen.findByRole('button', { name: /new issue/i })).toBeInTheDocument()
    } finally {
      MEMBERS.splice(0, MEMBERS.length, ...originalMembers)
    }
  })

  it('gates selection off for a member with no roles (Viewer)', async () => {
    const selected = await selectWithX({ ...MEMBERS[0], role: 'REVIEWER', roles: [] })
    expect(selected()).toBeNull()
  })
})

describe('empty states', () => {
  it('renders the Active-tab empty state when there are no active items', async () => {
    issues = issues.filter((i) => i.status === 'DONE')
    render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)
    expect(await screen.findByText('No active issues — nice work!')).toBeInTheDocument()
  })

  it('renders the All-tab empty state when there are no items at all', async () => {
    issues = []
    searchParamsValue = new URLSearchParams('view=all')
    render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)
    expect(await screen.findByText('No issues yet')).toBeInTheDocument()
  })

  it('offers a first-run empty state with a Connect-an-account link for a publishing Workflow with no items at all', async () => {
    issues = []
    VIEW = { ...BASE_VIEW, noun: 'Post', assetTypes: ['instagram_post'] }
    render(<WorkItemListView projectId="proj-1" slug="MARKETING" noun="Post" />)
    expect(await screen.findByText('No posts yet')).toBeInTheDocument()
    expect(
      screen.getByText('Connect a Facebook Page, Instagram account or TikTok creator, then write your first post.')
    ).toBeInTheDocument()
    const link = screen.getByRole('link', { name: 'Connect an account' })
    expect(link).toHaveAttribute('href', '/app/projects/proj-1/integrations')
    // The header keeps its own "New Post" action; the empty state offers a second one so the primary
    // action doesn't require scrolling back up.
    expect(screen.getAllByRole('button', { name: /New Post/ }).length).toBeGreaterThanOrEqual(2)
  })

  it('keeps the generic empty state for a publishing Workflow on a non-empty tab', async () => {
    // Items exist overall, just none in the active tab — the first-run state is for a Workflow with
    // no items at all, not for an ordinary "nothing active right now".
    issues = [{ ...baseIssues()[3]! }]
    VIEW = { ...BASE_VIEW, noun: 'Post', assetTypes: ['instagram_post'] }
    render(<WorkItemListView projectId="proj-1" slug="MARKETING" noun="Post" />)
    expect(await screen.findByText('No active posts — nice work!')).toBeInTheDocument()
    expect(screen.queryByText('No posts yet')).not.toBeInTheDocument()
  })
})

describe('display mode', () => {
  beforeEach(() => {
    // Pin "today" so the calendar opens on the month the fixture Work Item is scheduled in.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-03-15T12:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('renders the calendar when the Workflow declares default_view: calendar', async () => {
    VIEW = { ...BASE_VIEW, defaultView: 'calendar' }
    await renderList()

    await waitFor(() => expect(screen.getByTestId('work-item-calendar-grid')).toBeInTheDocument())
    expect(screen.queryByTestId('work-item-list')).not.toBeInTheDocument()
  })

  it('honors ?mode=calendar over the Workflow default', async () => {
    searchParamsValue = new URLSearchParams('mode=calendar')
    await renderList()

    expect(screen.getByTestId('work-item-calendar-grid')).toBeInTheDocument()
  })

  it('places scheduled Work Items on their fire dates in the calendar', async () => {
    VIEW = { ...BASE_VIEW, defaultView: 'calendar' }
    await renderList()

    await waitFor(() => expect(screen.getByTestId('calendar-day-2026-03-04')).toBeInTheDocument())
    const cell = screen.getByTestId('calendar-day-2026-03-04')
    expect(within(cell).getByTestId('calendar-chip-i1')).toHaveAttribute(
      'href',
      '/app/projects/proj-1/engineering/issues/COND-1'
    )
    // An unscheduled Work Item never lands on the grid (the unscheduled tray is a follow-up).
    expect(screen.queryByTestId('calendar-chip-i2')).not.toBeInTheDocument()
  })

  it('switches back to list and persists the choice', async () => {
    VIEW = { ...BASE_VIEW, defaultView: 'calendar' }
    await renderList()
    await waitFor(() => expect(screen.getByTestId('work-item-calendar-grid')).toBeInTheDocument())

    fireEvent.click(screen.getByTitle('List view'))

    expect(screen.getByTestId('work-item-list')).toBeInTheDocument()
    expect(screen.queryByTestId('work-item-calendar-grid')).not.toBeInTheDocument()
    expect(localStorage.getItem('wv_mode_proj-1_ENGINEERING')).toBe('list')
    expect(localStorage.getItem('wv_mode_explicit_proj-1_ENGINEERING')).toBe('1')
  })

  it('switches to board and persists the choice', async () => {
    await renderList()

    fireEvent.click(screen.getByTitle('Board view'))

    expect(screen.queryByTestId('work-item-list')).not.toBeInTheDocument()
    expect(localStorage.getItem('wv_mode_proj-1_ENGINEERING')).toBe('board')
  })

  it('restores a persisted calendar choice on remount', async () => {
    localStorage.setItem('wv_mode_proj-1_ENGINEERING', 'calendar')
    localStorage.setItem('wv_mode_explicit_proj-1_ENGINEERING', '1')
    await renderList()

    expect(screen.getByTestId('work-item-calendar-grid')).toBeInTheDocument()
  })
})

describe('bulk results and selection in every view', () => {
  it('reports "1 done, 1 failed" and retries just the failure', async () => {
    apiPatch.mockImplementationOnce(() => Promise.reject(new Error('nope'))).mockResolvedValueOnce(undefined)
    const user = userEvent.setup()
    await renderList()
    const firstLink = within(rowList()).getAllByRole('link')[0]
    act(() => firstLink.focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'j' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    await user.click(await screen.findByRole('button', { name: 'Change status' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Done' }))

    expect(await screen.findByTestId('bulk-result')).toHaveTextContent('1 done, 1 failed')
    apiPatch.mockClear()
    await user.click(screen.getByRole('button', { name: 'Retry failed' }))
    await waitFor(() => expect(apiPatch).toHaveBeenCalledTimes(1))
    expect(apiPatch).toHaveBeenCalledWith('/api/v2/projects/proj-1/work-items/i1', { status: 'DONE' }, 'token')
    await waitFor(() => expect(screen.getByTestId('bulk-result')).toHaveTextContent('1 done'))
  })

  it('surfaces the server\'s reason for a rejected item in the result line, not only "N failed"', async () => {
    apiPatch
      .mockImplementationOnce(() => Promise.reject(new Error('That time is too soon for TikTok')))
      .mockImplementationOnce(() => Promise.reject(new Error('That time is too soon for TikTok')))
    const user = userEvent.setup()
    await renderList()
    act(() => within(rowList()).getAllByRole('link')[0].focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'j' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    await user.click(await screen.findByRole('button', { name: 'Change status' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Done' }))
    // The same reason twice is shown once.
    expect(await screen.findByTestId('bulk-result')).toHaveTextContent('0 done, 2 failed: That time is too soon for TikTok')
  })

  it('selects cards on the board and shows the bulk bar', async () => {
    searchParamsValue = new URLSearchParams('mode=board')
    render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)
    fireEvent.click(await screen.findByLabelText('Select Zeta task'))
    expect(await screen.findByText('1 selected')).toBeInTheDocument()
  })

  it('selects rows from a checkbox in the list and shows the bulk bar', async () => {
    render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)
    fireEvent.click(await screen.findByLabelText('Select Zeta task'))
    expect(await screen.findByText('1 selected')).toBeInTheDocument()
  })

  it('has no selection checkboxes on the calendar', async () => {
    searchParamsValue = new URLSearchParams('mode=calendar')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-03-15T12:00:00Z'))
    try {
      render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)
      await screen.findByTestId('calendar-chip-' + (await screen.findAllByTestId(/^calendar-chip-/))[0].getAttribute('data-testid')!.replace('calendar-chip-', ''))
      expect(screen.queryByLabelText('Select Zeta task')).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('offers no row selection or bulk bar on a publishing workflow', async () => {
    VIEW = { ...BASE_VIEW, noun: 'Post', assetTypes: ['instagram_post'] }
    render(<WorkItemListView projectId="proj-1" slug="MARKETING" noun="Post" />)
    await waitFor(() => expect(screen.getAllByText('Zeta task').length).toBeGreaterThan(0))
    expect(screen.queryByLabelText('Select Zeta task')).toBeNull()
    act(() => within(rowList()).getAllByRole('link')[0].focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    expect(screen.queryByText('1 selected')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reschedule' })).toBeNull()
  })
})

describe('bulk actions act only on what is shown', () => {
  async function selectI1ThenSearchAlpha() {
    await renderList()
    act(() => within(rowList()).getAllByRole('link')[0].focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' }) // i1 (Zeta task)
    expect(await screen.findByText('1 selected')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'alpha' } }) // hides i1, shows i2
  }

  it('keeps a hidden selection, counts it as hidden, and disables the actions while nothing visible is selected', async () => {
    await selectI1ThenSearchAlpha()
    expect(await screen.findByText('0 selected')).toBeInTheDocument()
    expect(screen.getByText('(1 hidden by filters)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Change status' })).toBeDisabled()
    // Room is left under the last row for the fixed bar.
    expect(document.querySelector('div.h-20[aria-hidden]')).not.toBeNull()
  })

  it('sends a bulk status change for the visible selected rows only and leaves the hidden one selected', async () => {
    const user = userEvent.setup()
    await selectI1ThenSearchAlpha()
    act(() => within(rowList()).getAllByRole('link')[0].focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' }) // i2
    expect(await screen.findByText('1 selected')).toBeInTheDocument()
    expect(screen.getByText('(1 hidden by filters)')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Change status' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Done' }))

    await waitFor(() => expect(apiPatch).toHaveBeenCalledTimes(1))
    expect(apiPatch).toHaveBeenCalledWith('/api/v2/projects/proj-1/work-items/i2', { status: 'DONE' }, 'token')
    // i1 was never touched and is still selected (hidden) once the search is cleared.
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: '' } })
    await waitFor(() => expect(rowFor('i1')).toHaveAttribute('data-selected', 'true'))
  })

  it('words a partial failure as a full phrase for the action', async () => {
    apiPatch.mockImplementationOnce(() => Promise.reject(new Error('nope'))).mockResolvedValueOnce(undefined)
    const user = userEvent.setup()
    await renderList()
    act(() => within(rowList()).getAllByRole('link')[0].focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'j' })
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    await user.click(await screen.findByRole('button', { name: 'Change status' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Done' }))
    await waitFor(() => expect(toastErrorSpy).toHaveBeenCalledWith('1 of 2 Work Items failed to change status: nope'))
  })
})

describe('shared-path behaviour that must not change', () => {
  it('keeps a hidden selection and says "Nothing to change." when a bulk run has nothing to do', async () => {
    const user = userEvent.setup()
    await renderList()
    act(() => within(rowList()).getAllByRole('link')[0].focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' }) // i1 (Zeta, DRAFT)
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: 'alpha' } }) // shows only i2 (DRAFT)
    act(() => within(rowList()).getAllByRole('link')[0].focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' }) // i2
    await user.click(await screen.findByRole('button', { name: 'Change status' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Draft' })) // i2 is already Draft

    expect(await screen.findByTestId('bulk-result')).toHaveTextContent('Nothing to change.')
    expect(apiPatch).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Search'), { target: { value: '' } })
    await waitFor(() => expect(rowFor('i1')).toHaveAttribute('data-selected', 'true'))
    expect(rowFor('i2')).toHaveAttribute('data-selected', 'true')
  })

  it('offers only Change status and Assign on a non-publishing workflow', async () => {
    await renderList()
    act(() => within(rowList()).getAllByRole('link')[0].focus())
    fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
    const bar = within(await screen.findByRole('toolbar', { name: 'Selection actions' }))
    expect(bar.getByRole('button', { name: 'Change status' })).toBeInTheDocument()
    expect(bar.getByRole('button', { name: 'Assign' })).toBeInTheDocument()
    for (const name of ['Reschedule', 'Destinations', 'Tags', 'Delete', 'Retry failed']) {
      expect(bar.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.queryByTestId('destination-marks')).toBeNull()
  })

  it('renders a publishing list from an older cached response that lacks the new fields', async () => {
    VIEW = { ...BASE_VIEW, noun: 'Post', assetTypes: ['instagram_post'] }
    render(<WorkItemListView projectId="proj-1" slug="MARKETING" noun="Post" />)
    await waitFor(() => expect(screen.getAllByText('Zeta task').length).toBeGreaterThan(0))
    expect(within(rowFor('i1')).queryByTestId('destination-marks')).toBeNull()
  })

  it('shows no bulk bar to a REVIEWER on a publishing workflow', async () => {
    VIEW = { ...BASE_VIEW, noun: 'Post', assetTypes: ['instagram_post'] }
    // user-1 is the current user; make them a REVIEWER via the members mock for this render.
    const orig = MEMBERS[0]!.role
    ;(MEMBERS[0] as { role: string }).role = 'REVIEWER'
    try {
      render(<WorkItemListView projectId="proj-1" slug="MARKETING" noun="Post" />)
      await waitFor(() => expect(screen.getAllByText('Zeta task').length).toBeGreaterThan(0))
      act(() => within(rowList()).getAllByRole('link')[0].focus())
      fireEvent.keyDown(document.activeElement as Element, { key: 'x' })
      expect(screen.queryByRole('toolbar', { name: 'Selection actions' })).toBeNull()
    } finally {
      ;(MEMBERS[0] as { role: string }).role = orig
    }
  })

  it('asks for the list extras (thumbnail, destinations, Creative) and passes the usage filter through', async () => {
    VIEW = { ...BASE_VIEW, noun: 'Post', assetTypes: ['instagram_post'] }
    searchParamsValue = new URLSearchParams('mediaId=m1&view=all')
    listUrls.length = 0
    render(<WorkItemListView projectId="proj-1" slug="MARKETING" noun="Post" />)
    await waitFor(() => expect(listUrls.length).toBeGreaterThan(0))
    expect(listUrls[0]).toBe('/api/v2/projects/proj-1/work-items?workflow=MARKETING&enrich=true&mediaId=m1')
  })

  it('shows "No matching posts" with a Clear filter action, not the first-run onboarding, when a usage filter finds nothing', async () => {
    issues = []
    VIEW = { ...BASE_VIEW, noun: 'Post', assetTypes: ['instagram_post'] }
    searchParamsValue = new URLSearchParams('creativeId=c1&view=all')
    render(<WorkItemListView projectId="proj-1" slug="MARKETING" noun="Post" />)
    expect(await screen.findByText('No matching posts')).toBeInTheDocument()
    expect(screen.queryByText('No posts yet')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Connect an account' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Clear filter' })).toHaveAttribute('href', '/app/projects/proj-1/engineering/posts')
  })


  it('still shows the first-run onboarding for a publishing workflow with no filter and no posts', async () => {
    issues = []
    VIEW = { ...BASE_VIEW, noun: 'Post', assetTypes: ['instagram_post'] }
    render(<WorkItemListView projectId="proj-1" slug="MARKETING" noun="Post" />)
    expect(await screen.findByText('No posts yet')).toBeInTheDocument()
  })

  it('keeps selection checkboxes visible on touch and narrow screens, revealed on hover for desktop', async () => {
    searchParamsValue = new URLSearchParams('mode=board')
    render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)
    const box = await screen.findByLabelText('Select Zeta task')
    const wrapper = box.closest('div[class*="absolute"]') as HTMLElement
    expect(wrapper.className).toContain('group-hover:opacity-100')
    expect(wrapper.className).toContain('max-md:opacity-100')
    expect(wrapper.className).toContain('[@media(hover:none)]:opacity-100')
  })

  it('says the filtered list shows every state when opened from a Creative or Media link', async () => {
    VIEW = { ...BASE_VIEW, noun: 'Post', assetTypes: ['instagram_post'] }
    searchParamsValue = new URLSearchParams('creativeId=c1&view=all')
    render(<WorkItemListView projectId="proj-1" slug="MARKETING" noun="Post" />)
    expect(await screen.findByTestId('usage-filter')).toHaveTextContent('in every state')
  })
})

describe('search', () => {
  it('filters by title, display id and tag, and Clear filters resets it', async () => {
    issues = [
      ...baseIssues(),
      { ...baseIssues()[0]!, id: 'i5', title: 'Tagged thing', displayId: 'COND-5', tags: ['launch'] },
    ]
    await renderList()
    const box = screen.getByLabelText('Search')

    fireEvent.change(box, { target: { value: 'alpha' } })
    expect(rowFor('i2')).toBeTruthy()
    expect(document.getElementById('wi-row-i1')).toBeNull()

    fireEvent.change(box, { target: { value: 'cond-1' } })
    expect(rowFor('i1')).toBeTruthy()
    expect(document.getElementById('wi-row-i2')).toBeNull()

    fireEvent.change(box, { target: { value: 'launch' } })
    expect(rowFor('i5')).toBeTruthy()
    expect(document.getElementById('wi-row-i1')).toBeNull()

    fireEvent.change(box, { target: { value: 'zzz-nothing' } })
    fireEvent.click(await screen.findByRole('button', { name: 'Clear filters' }))
    expect(rowFor('i1')).toBeTruthy()
    expect(box).toHaveValue('')
  })
})

describe('publishing workflow rows and grid', () => {
  beforeEach(() => {
    VIEW = { ...BASE_VIEW, noun: 'Post', assetTypes: ['instagram_post'] }
    issues = [
      {
        ...baseIssues()[0]!,
        externalLinks: [{ url: 'https://instagram.com/p/1', type: 'instagram_post' }],
      },
      baseIssues()[1]!,
    ]
  })

  function renderPosts() {
    render(<WorkItemListView projectId="proj-1" slug="MARKETING" noun="Post" />)
    return waitFor(() => expect(screen.getAllByText('Zeta task').length).toBeGreaterThan(0))
  }

  it('shows destination marks and the scheduled time on rows', async () => {
    await renderPosts()
    const row = rowFor('i1')
    expect(within(row).getByTestId('destination-marks')).toBeInTheDocument()
    expect(within(row).getByTestId('row-schedule')).toHaveTextContent('Mar 4')
    expect(within(rowFor('i2')).queryByTestId('destination-marks')).toBeNull()
  })

  it('does not enrich rows of a non-publishing workflow', async () => {
    VIEW = BASE_VIEW
    await renderList()
    expect(within(rowFor('i1')).queryByTestId('row-schedule')).toBeNull()
  })

  it('switches to the grid, with no selection checkboxes', async () => {
    await renderPosts()
    fireEvent.click(screen.getByTitle('Grid view'))
    expect(screen.getByTestId('work-item-grid')).toBeInTheDocument()
    expect(screen.queryByTestId('work-item-list')).not.toBeInTheDocument()
    expect(localStorage.getItem('wv_mode_proj-1_MARKETING')).toBe('grid')
    expect(screen.queryByLabelText('Select Zeta task')).toBeNull()
  })

  it('offers no grid toggle on a non-publishing workflow', async () => {
    VIEW = BASE_VIEW
    await renderList()
    expect(screen.queryByTitle('Grid view')).toBeNull()
  })
})

describe('delivery tracking', () => {
  const SIGNALS = { blocked: false, blockedBy: [] as [], ready: false, stale: false, needsInput: false }

  function withDelivery() {
    issues = baseIssues().map((i) => {
      if (i.id === 'i1') return { ...i, priority: 'P2' as const, dueOn: '2026-02-01', milestoneId: 'm1', milestoneName: 'Beta', childCount: 3, signals: { ...SIGNALS, blocked: true } }
      if (i.id === 'i2') return { ...i, priority: 'P0' as const, milestoneId: 'm2', milestoneName: 'GA', signals: { ...SIGNALS, needsInput: true } }
      if (i.id === 'i3') return { ...i, dueOn: '2026-01-10', signals: { ...SIGNALS, ready: true } }
      return i
    })
  }

  /** Display ids of the rows, top to bottom. */
  function rowOrder() {
    return [...rowList().querySelectorAll('[id^="wi-row-"] .font-mono')].map((el) => el.textContent)
  }

  it('lists top-level items only, with no sub-items toggle', async () => {
    await renderList()
    expect(listUrls[0]).not.toContain('parentId')
    expect(screen.queryByRole('switch', { name: 'Show sub-items' })).not.toBeInTheDocument()
  })

  it('ignores a leftover sub-items preference from the removed toggle', async () => {
    localStorage.setItem('wv_subitems_proj-1_ENGINEERING', 'on')
    await renderList()
    expect(listUrls[0]).not.toContain('parentId')
  })

  it('shows a sub-items chip, a priority chip and blocked / needs input badges on rows', async () => {
    withDelivery()
    await renderList()
    const first = within(rowFor('i1'))
    expect(first.getByText('3 sub-items')).toBeInTheDocument()
    expect(first.getByText('P2')).toBeInTheDocument()
    expect(first.getByText('Blocked')).toBeInTheDocument()
    expect(within(rowFor('i2')).getByText('Needs input')).toBeInTheDocument()
    expect(within(rowFor('i3')).queryByText('Blocked')).toBeNull()
  })

  it('sorts by priority, most urgent first and unprioritised last', async () => {
    withDelivery()
    await renderList()
    fireEvent.change(screen.getByLabelText('Sort:'), { target: { value: 'priority' } })
    // Draft group: P0 (COND-2) before P2 (COND-1).
    expect(rowOrder().slice(0, 2)).toEqual(['COND-2', 'COND-1'])
  })

  it('sorts by due date, soonest first and undated last', async () => {
    withDelivery()
    issues = issues.map((i) => (i.id === 'i2' ? { ...i, status: 'IN_PROGRESS', dueOn: '2026-03-01' } : i))
    await renderList()
    fireEvent.change(screen.getByLabelText('Sort:'), { target: { value: 'dueOn' } })
    // In Progress group: COND-3 (Jan 10) before COND-2 (Mar 1).
    const order = rowOrder()
    expect(order.indexOf('COND-3')).toBeLessThan(order.indexOf('COND-2'))
  })

  async function pickFilter(option: string) {
    fireEvent.pointerDown(screen.getByRole('button', { name: /Filter/ }), { button: 0, ctrlKey: false })
    const item = await screen.findByRole('menuitem', { name: option })
    fireEvent.click(item)
  }

  it('filters by priority', async () => {
    withDelivery()
    await renderList()
    await pickFilter('P0 · Urgent')
    expect(screen.getByLabelText('Remove priority filter: P0 · Urgent')).toBeInTheDocument()
    expect(rowOrder()).toEqual(['COND-2'])
  })

  it('filters by milestone', async () => {
    withDelivery()
    await renderList()
    await pickFilter('Beta')
    expect(rowOrder()).toEqual(['COND-1'])
  })

  it('filters by signal', async () => {
    withDelivery()
    await renderList()
    await pickFilter('Needs input')
    expect(rowOrder()).toEqual(['COND-2'])
  })
})

describe('page description and empty board', () => {
  const PARTNERS_VIEW: WorkflowView = {
    ...BASE_VIEW,
    slug: 'CREATORS',
    noun: 'Partner',
    area: 'MARKETING',
    defaultView: 'board',
    types: ['CREATOR'],
    statuses: [
      { id: 'PROSPECT', label: 'Prospect', category: 'open' },
      { id: 'BRIEFED', label: 'Briefed', category: 'in_progress' },
      { id: 'POSTED', label: 'Posted', category: 'in_progress' },
    ],
    description: 'Outside creators and partners you brief or pay to post about your product.',
  }

  it('shows the Workflow description under the title', async () => {
    VIEW = { ...BASE_VIEW, description: 'Specs and bugs, from draft to done.' }
    await renderList()
    expect(screen.getByText('Specs and bugs, from draft to done.')).toBeInTheDocument()
  })

  it('shows no description line when the Workflow has none', async () => {
    await renderList()
    expect(screen.queryByText('Specs and bugs, from draft to done.')).not.toBeInTheDocument()
  })

  it('shows one empty state with a Creatives link on an empty Partners board', async () => {
    VIEW = PARTNERS_VIEW
    issues = []
    render(<WorkItemListView projectId="proj-1" slug="CREATORS" noun="Partner" />)
    expect(await screen.findByText('No partners yet')).toBeInTheDocument()
    expect(screen.getByText(/Add an outside creator you brief or pay/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Creatives' }).getAttribute('href')).toBe('/app/projects/proj-1/marketing/creatives')
    // One explanation, not an empty box per column.
    expect(screen.queryAllByText('No partners')).toHaveLength(0)
  })

  it('keeps the per-column boxes once the board has an item', async () => {
    VIEW = PARTNERS_VIEW
    issues = [
      { id: 'p1', title: 'Jo', type: 'CREATOR', status: 'PROSPECT', updatedAt: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z', displayId: 'P-1' },
    ]
    render(<WorkItemListView projectId="proj-1" slug="CREATORS" noun="Partner" />)
    expect((await screen.findAllByText('Jo')).length).toBeGreaterThan(0)
    expect(screen.queryByText('No partners yet')).not.toBeInTheDocument()
    expect(screen.getAllByText('No partners').length).toBeGreaterThan(0)
  })

  it('shows no Creatives link on another workflow empty board', async () => {
    VIEW = { ...PARTNERS_VIEW, slug: 'OTHER', noun: 'Lead', description: undefined }
    issues = []
    render(<WorkItemListView projectId="proj-1" slug="OTHER" noun="Lead" />)
    expect(await screen.findByText('No leads yet')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Creatives' })).not.toBeInTheDocument()
  })

  it('honours a stored calendar preference while the view is loading (no list first)', async () => {
    localStorage.setItem('wv_mode_proj-1_ENGINEERING', 'calendar')
    localStorage.setItem('wv_mode_explicit_proj-1_ENGINEERING', '1')
    SETTLED = false
    render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)
    await waitFor(() => expect(screen.getByTestId('work-item-calendar-grid')).toBeInTheDocument())
    expect(screen.queryByTestId('work-item-list')).not.toBeInTheDocument()

    expect(localStorage.getItem('wv_mode_proj-1_ENGINEERING')).toBe('calendar')
  })

  it('clears a stored calendar preference once the Workflow is known not to allow it', async () => {
    VIEW = { ...BASE_VIEW, properties: [] }
    localStorage.setItem('wv_mode_proj-1_ENGINEERING', 'calendar')
    localStorage.setItem('wv_mode_explicit_proj-1_ENGINEERING', '1')
    await renderList()

    expect(screen.queryByTestId('work-item-calendar-grid')).not.toBeInTheDocument()
    await waitFor(() => expect(localStorage.getItem('wv_mode_proj-1_ENGINEERING')).toBeNull())
    expect(localStorage.getItem('wv_mode_explicit_proj-1_ENGINEERING')).toBeNull()
  })

  it('does not clear a stored calendar preference judged from a stale cached view', async () => {
    VIEW = { ...BASE_VIEW, properties: [] }
    FRESH = false
    localStorage.setItem('wv_mode_proj-1_ENGINEERING', 'calendar')
    localStorage.setItem('wv_mode_explicit_proj-1_ENGINEERING', '1')
    render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)
    await waitFor(() => expect(screen.getByTestId('work-item-calendar-grid')).toBeInTheDocument())

    expect(localStorage.getItem('wv_mode_proj-1_ENGINEERING')).toBe('calendar')
  })

  it('keeps the stored preference when the calendar came from a URL mode', async () => {
    VIEW = { ...BASE_VIEW, properties: [] }
    searchParamsValue = new URLSearchParams('mode=calendar')
    localStorage.setItem('wv_mode_proj-1_ENGINEERING', 'board')
    await renderList()

    expect(screen.queryByTestId('work-item-calendar-grid')).not.toBeInTheDocument()
    expect(localStorage.getItem('wv_mode_proj-1_ENGINEERING')).toBe('board')
  })

  it('shows the Workflow default mode after clearing a stale calendar preference', async () => {
    VIEW = { ...BASE_VIEW, properties: [], defaultView: 'board' }
    localStorage.setItem('wv_mode_proj-1_ENGINEERING', 'calendar')
    localStorage.setItem('wv_mode_explicit_proj-1_ENGINEERING', '1')
    render(<WorkItemListView projectId="proj-1" slug="ENGINEERING" noun="Issue" />)

    await waitFor(() => expect(localStorage.getItem('wv_mode_proj-1_ENGINEERING')).toBeNull())
    expect(screen.queryByTestId('work-item-calendar-grid')).not.toBeInTheDocument()
    expect(screen.queryByTestId('work-item-list')).not.toBeInTheDocument()
  })
})
