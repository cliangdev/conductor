import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { WorkflowView } from '@/types/workItem'

const { phone } = vi.hoisted(() => ({ phone: { value: true } }))
vi.mock('@/lib/useBreakpoint', () => ({
  useIsDesktop: () => !phone.value,
  useBreakpoint: () => ({ isDesktop: !phone.value, isMobile: phone.value }),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'user-1' } }),
}))
vi.mock('@/components/layout/CommandPalette', () => ({ registerPaletteActions: () => () => {} }))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))
vi.mock('@/components/markdown/CommentableHtmlDocument', () => ({
  CommentableHtmlDocument: ({ toolbarAction }: { toolbarAction?: React.ReactNode }) => (
    <div data-testid="html-doc">{toolbarAction}</div>
  ),
}))

const VIEW: WorkflowView = {
  slug: 'ENGINEERING',
  noun: 'PRD',
  area: 'ENGINEERING',
  defaultView: 'list',
  version: 1,
  types: ['PRD'],
  statuses: [
    { id: 'DRAFT', label: 'Draft', category: 'open' },
    { id: 'IN_REVIEW', label: 'In Review', category: 'in_progress' },
    { id: 'DONE', label: 'Done', category: 'terminal' },
  ],
  transitions: [
    { from: 'DRAFT', to: 'IN_REVIEW', label: 'Submit for review' },
    {
      from: 'IN_REVIEW',
      to: 'DONE',
      label: 'Approve & Close',
      requiresReview: true,
      reviewOutcomes: ['approve', 'request_changes', 'comment'],
    },
  ],
}
vi.mock('@/lib/workflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workflows')>()
  return {
    ...actual,
    useWorkflowView: () => VIEW,
    useWorkflowViewSettled: () => ({ view: VIEW, settled: true }),
  }
})

const { toastErrorSpy, toastSuccessSpy } = vi.hoisted(() => ({ toastErrorSpy: vi.fn(), toastSuccessSpy: vi.fn() }))
vi.mock('@/components/ui/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/toast')>()
  return { ...actual, toastError: toastErrorSpy, toastSuccess: toastSuccessSpy }
})

let ISSUE: Record<string, unknown>
let DOCS: Record<string, unknown>[]
let TRANSITIONS: { toStatus: string; label: string; requiresReview?: boolean }[]
let failReview = false
const MEMBERS = [{ userId: 'user-1', role: 'ADMIN', name: 'Ada Admin', email: 'ada@x.com' }]

const apiPatch = vi.fn().mockResolvedValue(undefined)
const apiPost = vi.fn(async (url: string) => {
  if (url.includes('/reviews') && failReview) throw new Error('boom')
  return undefined
})

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    if (url.includes('/documents')) return Promise.resolve(DOCS)
    if (url.includes('/reviewers')) return Promise.resolve([{ userId: 'user-1', name: 'Ada Admin', email: 'ada@x.com' }])
    if (url.includes('/available-transitions')) return Promise.resolve({ workflow: 'ENGINEERING', transitions: TRANSITIONS })
    if (url.includes('/members')) return Promise.resolve(MEMBERS)
    return Promise.resolve([])
  },
  apiPost: (...a: Parameters<typeof apiPost>) => apiPost(...a),
  apiPatch: (...a: unknown[]) => apiPatch(...a),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDetailView } from './WorkItemDetailView'
import { invalidateMembersCache } from '@/lib/workflows'

async function renderView() {
  render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
  await screen.findByText('My PRD')
}

beforeEach(() => {
  vi.clearAllMocks()
  phone.value = true
  failReview = false
  ISSUE = {
    id: 'wi-1',
    title: 'My PRD',
    type: 'PRD',
    status: 'DRAFT',
    displayId: 'COND-42',
    createdBy: 'user-2',
    createdAt: '2026-07-01T00:00:00Z',
    updatedAt: '2026-07-10T00:00:00Z',
    assignee: { userId: 'user-1', name: 'Ada Admin' },
    workflow: 'ENGINEERING',
  }
  DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: '<html><body><p>hi</p></body></html>' }]
  TRANSITIONS = [
    { toStatus: 'IN_REVIEW', label: 'Submit for review' },
    { toStatus: 'DONE', label: 'Close' },
  ]
  localStorage.clear()
  invalidateMembersCache('proj-1')
})

describe('Work Item detail below md', () => {
  it('lists every available transition in the header overflow menu and calls the transition API', async () => {
    await renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'More actions' }))
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: /submit for review/i })).toBeInTheDocument()
    await userEvent.click(within(menu).getByRole('menuitem', { name: /close/i }))
    await waitFor(() =>
      expect(apiPatch).toHaveBeenCalledWith(expect.stringContaining('/work-items/wi-1'), { status: 'DONE' }, 'token'),
    )
  })

  it('offers Assign and Copy link in the same menu', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'More actions' }))
    expect(await screen.findByRole('menuitem', { name: 'Assign' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledWith(window.location.href)
  })

  it('has no header overflow menu at desktop width', async () => {
    phone.value = false
    await renderView()
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument()
  })

  it('keeps an HTML document inside the page gutters and leaves room for the review bar', async () => {
    await renderView()
    const doc = await screen.findByTestId('html-doc')
    expect(doc.parentElement!.className).not.toContain('-mx-')
    expect(document.getElementById('wi-tabpanel-main')!.parentElement!.className).toContain(
      'max-md:pb-[var(--fixed-bar-h,0px)]',
    )
  })

  it('offers Full view for an HTML document on a phone', async () => {
    await renderView()
    expect(await screen.findByRole('button', { name: 'Full view' })).not.toHaveClass('hidden')
  })

  it('offers Full view for a markdown document on a phone, and Exit full view in the overlay', async () => {
    DOCS = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one' }]
    await renderView()
    const button = await screen.findByRole('button', { name: 'Full view' })
    expect(button.className).not.toContain('hidden')
    await userEvent.click(button)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('button', { name: 'Exit full view' })).toBeInTheDocument()
  })

  it('lets the tab strip scroll sideways instead of widening the page', async () => {
    await renderView()
    const list = screen.getByRole('tablist', { name: 'Work item content' })
    expect(list.className).toContain('max-md:overflow-x-auto')
  })

  it('shows the PRD contents bar below 960px and the rail only from 960px (the PRD frame is as wide as the page)', () => {
    const template = readFileSync(
      resolve(__dirname, '../../../../conductor-tools/assets/claude/skills/conductor-prd/template.html'),
      'utf8',
    )
    expect(template).toContain('data-prd-toc')
    const railQuery = template.indexOf('@media (min-width:960px)')
    expect(railQuery).toBeGreaterThan(-1)
    expect(template.slice(0, railQuery)).toMatch(/\.toc\b/)
  })
})

describe('review bar handoffs', () => {
  beforeEach(() => {
    ISSUE = { ...ISSUE, status: 'IN_REVIEW' }
    DOCS = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one' }]
    phone.value = false
  })

  it('leaves a failed verdict to the bar inline Retry, with no second toast', async () => {
    failReview = true
    await renderView()
    await userEvent.click(await screen.findByRole('button', { name: /start review/i }))
    const bar = await screen.findByTestId('review-bar')
    await userEvent.click(within(bar).getByRole('button', { name: 'Approve' }))
    expect(await within(screen.getByTestId('review-bar')).findByRole('alert')).toHaveTextContent(/failed to submit review/i)
    expect(toastErrorSpy).not.toHaveBeenCalled()
    failReview = false
    await userEvent.click(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(toastSuccessSpy).toHaveBeenCalledWith('Review submitted'))
  })
})
