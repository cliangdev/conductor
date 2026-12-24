import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { WorkflowView } from '@/types/workItem'

const { pushSpy } = vi.hoisted(() => ({ pushSpy: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: pushSpy }) }))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'user-1' } }),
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
    {
      from: 'IN_REVIEW',
      to: 'DONE',
      label: 'Approve & Close',
      requiresReview: true,
      reviewOutcomes: ['approve', 'request_changes', 'comment'],
    },
  ],
}

// A publishing Workflow, for the Post page's own block at the end. Set `viewOverride` per test.
const MARKETING: WorkflowView = {
  slug: 'MARKETING',
  noun: 'Post',
  area: 'MARKETING',
  defaultView: 'calendar',
  version: 1,
  types: ['POST'],
  assetTypes: ['facebook_post', 'instagram_post'],
  statuses: [
    { id: 'DRAFT', label: 'Draft', category: 'open' },
    { id: 'IN_REVIEW', label: 'In review', category: 'in_progress' },
    { id: 'APPROVED', label: 'Approved', category: 'in_progress' },
    { id: 'SCHEDULED', label: 'Scheduled', category: 'in_progress' },
    { id: 'PUBLISHED', label: 'Published', category: 'terminal' },
  ],
  transitions: [
    { from: 'DRAFT', to: 'IN_REVIEW', label: 'Submit for review' },
    { from: 'IN_REVIEW', to: 'APPROVED', label: 'Approve', requiresReview: true, reviewOutcomes: ['approve', 'request_changes'] },
    { from: 'APPROVED', to: 'SCHEDULED', label: 'Schedule' },
    { from: 'SCHEDULED', to: 'APPROVED', label: 'Unschedule' },
  ],
}
let viewOverride: WorkflowView | null = null

vi.mock('@/lib/workflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workflows')>()
  return { ...actual, useWorkflowView: () => viewOverride ?? VIEW, useWorkflowViewSettled: () => ({ view: viewOverride ?? VIEW, settled: true }) }
})

vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))

const { registerSpy, unregisterSpy } = vi.hoisted(() => ({
  registerSpy: vi.fn(),
  unregisterSpy: vi.fn(),
}))
vi.mock('@/components/layout/CommandPalette', () => ({
  registerPaletteActions: (group: unknown) => {
    registerSpy(group)
    return unregisterSpy
  },
}))

vi.mock('@/components/ui/modal', () => ({
  Modal: ({
    open,
    children,
    title,
    footer,
  }: {
    open: boolean
    children: React.ReactNode
    title: string
    footer?: React.ReactNode
  }) =>
    open ? (
      <div data-testid="modal">
        <h2>{title}</h2>
        {children}
        {footer}
      </div>
    ) : null,
}))

const { toastErrorSpy, toastSuccessSpy } = vi.hoisted(() => ({
  toastErrorSpy: vi.fn(),
  toastSuccessSpy: vi.fn(),
}))
vi.mock('@/components/ui/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/toast')>()
  return { ...actual, toastError: toastErrorSpy, toastSuccess: toastSuccessSpy }
})

interface MockDoc {
  id: string
  filename: string
  contentType: string
  content?: string
  contentHash?: string | null
}

interface MockComment {
  id: string
  documentId: string
  authorId: string
  authorName: string
  content: string
  lineNumber?: number
  createdAt: string
  resolvedAt?: string | null
  replies: { id: string; authorId: string; authorName: string; content: string; createdAt: string }[]
}

interface MockReviewer {
  userId: string
  name: string
  email: string
  reviewVerdict?: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED'
}

interface MockReview {
  reviewerId: string
  name: string
  verdict: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED'
  body?: string
  submittedAt: string
}

let ISSUE: Record<string, unknown>
let DOCS: MockDoc[]
let COMMENTS: MockComment[]
let REVIEWERS: MockReviewer[]
let REVIEWS: MockReview[]
const MEMBERS = [
  { userId: 'user-1', role: 'ADMIN', name: 'Ada Admin', email: 'ada@x.com' },
  { userId: 'user-2', role: 'CREATOR', name: 'Cara Creator', email: 'cara@x.com' },
  { userId: 'user-3', role: 'REVIEWER', name: 'Rita Reviewer', email: 'rita@x.com' },
]
const TRANSITIONS = [{ toStatus: 'DONE', label: 'Approve & Close', requiresReview: true }]

const apiPost = vi.fn(async (url: string, body: Record<string, unknown>, _token?: string): Promise<unknown> => {
  if (url.includes('/reviewers')) {
    REVIEWERS = [...REVIEWERS, { userId: body.userId as string, name: 'Rita Reviewer', email: 'rita@x.com' }]
  } else if (url.includes('/reviews')) {
    // The server moves the item on a verdict (approval schedules, request-changes sends back); the
    // page has to notice without a reload.
    if (ISSUE.status === 'IN_REVIEW') ISSUE = { ...ISSUE, status: 'DONE' }
    REVIEWS = [
      ...REVIEWS,
      {
        reviewerId: 'user-1',
        name: 'Ada Admin',
        verdict: body.verdict as MockReview['verdict'],
        body: body.body as string | undefined,
        submittedAt: new Date().toISOString(),
      },
    ]
  } else if (url.includes('/comments')) {
    const created: MockComment = {
      id: `posted-${COMMENTS.length}`,
      documentId: (body.target as { documentId: string }).documentId,
      authorId: 'user-1',
      authorName: 'Ada Admin',
      content: body.content as string,
      lineNumber: body.lineNumber as number,
      createdAt: new Date().toISOString(),
      replies: [],
    }
    COMMENTS = [...COMMENTS, created]
    return created
  }
  return undefined
})
const apiPatch = vi.fn().mockResolvedValue(undefined)
const apiPut = vi.fn(async (url: string, body: { content: string; contentType: string }) => {
  const filename = decodeURIComponent(url.split('/documents/')[1])
  const existing = DOCS.find((d) => d.filename === filename)
  if (existing) Object.assign(existing, { content: body.content, contentType: body.contentType })
  else DOCS = [...DOCS, { id: `doc-${DOCS.length + 1}`, filename, contentType: body.contentType, content: body.content }]
  return undefined
})
const apiDelete = vi.fn(async (url: string, _token: string) => {
  const userId = url.match(/reviewers\/([^/]+)$/)?.[1]
  if (userId) REVIEWERS = REVIEWERS.filter((r) => r.userId !== userId)
})

// Toggled per-test to exercise the "couldn't load" notices for the role and reviews loaders — both
// otherwise fail silently (a role read defaults to REVIEWER, an unreadable reviews list just stays
// empty), so a test has to force the underlying fetch to reject to see the notice at all.
let failMembers = false
let failReviews = false

// The Post page's own traffic. Plain objects; the shapes are the server's.
const PUBLISH_OPTIONS = [
  { platform: 'facebook', connectorId: 'meta', connectionId: 'fb', label: 'Rexipe', lane: 'NATIVE' },
  { platform: 'instagram', connectorId: 'meta', connectionId: 'ig', label: '@rexipeio', lane: 'APP_MANAGED' },
]
let PUBLISH_SELECTION: unknown[] = []
let PREFLIGHT: Record<string, unknown> = {}
// A Post's media (some from a Creative), its slide-text changes and the Creative those come from.
let ASSETS: unknown[] = []
let CONTENT_CHANGES: unknown[] = []
let SLIDESHOW_CREATIVE: object | null = null

// Secondary sections held back to prove the page does not wait on them; every GET is recorded.
let holdSecondary = false
const getUrls: string[] = []
const NEVER = new Promise<never>(() => {})

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    getUrls.push(url)
    if (holdSecondary && /\/(documents|comments|reviews|assets|members)(\?|$)/.test(url)) return NEVER
    if (url.endsWith('/work-items/wi-broken')) return Promise.reject(new Error('parent down'))
    if (/\/work-items\/[^/]+$/.test(url) && !url.includes('?')) return Promise.resolve(ISSUE)
    if (url.endsWith('/tree')) return Promise.resolve({ id: 'wi-1', displayId: 'COND-42', title: 'My PRD', type: 'PRD', status: 'IN_REVIEW', childCount: 0, criteriaTotal: 0, criteriaMet: 0, children: [] })
    if (url.endsWith('/content-changes')) return Promise.resolve({ changes: CONTENT_CHANGES })
    if (url.endsWith('/marketing/creatives/cr-1')) return SLIDESHOW_CREATIVE ? Promise.resolve(SLIDESHOW_CREATIVE) : Promise.reject(new Error('no creative'))
    if (url.includes('/documents')) return Promise.resolve(DOCS)
    if (url.includes('/comments')) {
      // The unified resource lists one document's comments; the older Work Item route lists them all.
      const doc = url.match(/documentId=([^&]+)/)
      return Promise.resolve(doc ? COMMENTS.filter((c) => c.documentId === decodeURIComponent(doc[1])) : COMMENTS)
    }
    if (url.includes('/reviewers')) return Promise.resolve(REVIEWERS)
    if (url.includes('/reviews')) return failReviews ? Promise.reject(new Error('reviews down')) : Promise.resolve(REVIEWS)
    if (url.includes('/assets')) return Promise.resolve(ASSETS)
    if (url.includes('/available-transitions')) return Promise.resolve({ workflow: 'ENGINEERING', transitions: TRANSITIONS })
    if (url.endsWith('/projects/proj-1/publish-targets')) return Promise.resolve(PUBLISH_OPTIONS)
    if (url.endsWith('/work-items/wi-1/publish-targets')) return Promise.resolve(PUBLISH_SELECTION)
    if (url.includes('/publish-preflight')) return Promise.resolve(PREFLIGHT)
    if (url.includes('/publish-metrics')) return Promise.resolve({ workItemId: 'wi-1', targets: [], totals: null })
    if (url.includes('/publish-consent')) return Promise.resolve({ workItemId: 'wi-1', required: false, valid: false, verdict: 'NOT_REQUIRED' })
    if (url.includes('/members')) return failMembers ? Promise.reject(new Error('members down')) : Promise.resolve(MEMBERS)
    return Promise.resolve([])
  },
  apiPost: (...args: Parameters<typeof apiPost>) => apiPost(...args),
  apiPatch: (...args: unknown[]) => apiPatch(...args),
  apiPut: (...args: Parameters<typeof apiPut>) => apiPut(...args),
  apiDelete: (...args: Parameters<typeof apiDelete>) => apiDelete(...args),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDetailView } from './WorkItemDetailView'
import { creative as creativeFixture } from '@/components/marketing/creatives/slideTextFixtures'
import { invalidateMembersCache } from '@/lib/workflows'

function resetFixtures() {
  ISSUE = {
    id: 'wi-1',
    title: 'My PRD',
    type: 'PRD',
    status: 'IN_REVIEW',
    displayId: 'COND-42',
    createdBy: 'user-2',
    createdAt: '2026-07-01T00:00:00Z',
    updatedAt: '2026-07-10T00:00:00Z',
    assignee: { userId: 'user-1', name: 'Ada Admin' },
    workflow: 'ENGINEERING',
  }
  DOCS = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one\nline two\nline three' }]
  COMMENTS = []
  REVIEWERS = [{ userId: 'user-1', name: 'Ada Admin', email: 'ada@x.com' }]
  REVIEWS = []
  viewOverride = null
  PUBLISH_SELECTION = []
  ASSETS = []
  CONTENT_CHANGES = []
  SLIDESHOW_CREATIVE = null
  PREFLIGHT = {
    publishing: true,
    ready: true,
    blockers: [],
    warnings: [],
    nextTransition: { to: 'IN_REVIEW', label: 'Submit for review', requiresReview: false },
    consent: { required: false, verdict: 'NOT_REQUIRED' },
    review: { gated: false, assignedReviewers: 0, satisfied: false },
  }
  localStorage.clear()
  invalidateMembersCache('proj-1')
}

// The page writes the open tab into the address bar; every test starts from a clean URL.
beforeEach(() => window.history.replaceState(null, '', '/app/projects/proj-1/engineering/issues/COND-42'))

/** Selects `text` in the rendered document and drafts (in review mode) or posts a comment on it. */
async function draftOnText(text: string, comment: string) {
  const md = screen.getByTestId('markdown')
  const node = md.firstChild as Text
  const start = node.data.indexOf(text)
  window.getSelection()!.setBaseAndExtent(node, start, node, start + text.length)
  fireEvent.mouseUp(md)
  fireEvent.click(await screen.findByRole('button', { name: 'Comment on selection' }))
  await userEvent.type(screen.getByPlaceholderText(/add a comment/i), comment)
  await userEvent.click(within(await screen.findByTestId('comment-popover')).getByRole('button', { name: 'Comment' }))
}

async function renderView() {
  const utils = render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
  await screen.findByText('My PRD')
  return utils
}

describe('WorkItemDetailView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetFixtures()
    failMembers = false
    failReviews = false
    holdSecondary = false
    getUrls.length = 0
  })

  it('renders the item as soon as it and its reviewers are in, without waiting on the other sections', async () => {
    holdSecondary = true
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    expect(await screen.findByText('My PRD')).toBeInTheDocument()
    // The documents section shows its own placeholder rather than blocking the page.
    expect(screen.getByLabelText('Loading documents')).toBeInTheDocument()
    expect(screen.queryByText('No documents yet')).not.toBeInTheDocument()
  })

  it('does not fetch the item a second time when the route hands it over', async () => {
    render(
      <WorkItemDetailView
        projectId="proj-1"
        workItemId="wi-1"
        slug="ENGINEERING"
        initialItem={ISSUE as never}
      />
    )
    expect(await screen.findByText('My PRD')).toBeInTheDocument()
    await waitFor(() => expect(getUrls.some((u) => u.endsWith('/documents'))).toBe(true))
    expect(getUrls.filter((u) => /\/work-items\/wi-1$/.test(u))).toHaveLength(0)
  })

  it('loads the project-wide tag suggestions only when the tag input is used', async () => {
    await renderView()
    expect(getUrls.filter((u) => /\/work-items$/.test(u))).toHaveLength(0)
    await userEvent.click(screen.getByLabelText('Add a tag'))
    await waitFor(() => expect(getUrls.filter((u) => /\/work-items$/.test(u))).toHaveLength(1))
  })

  it.each([['DRAFT', true], ['IN_REVIEW', false], ['APPROVED', false], ['SCHEDULED', false]])(
    'a Post title in %s can be edited: %s (an approval does not cover a later title)', async (status, editable) => {
      viewOverride = MARKETING
      ISSUE = { ...ISSUE, status, workflow: 'MARKETING' }
      await renderView()
      await waitFor(() => expect(getUrls.some((u) => u.includes('/publish-preflight'))).toBe(true))
      await waitFor(() => expect(screen.queryByRole('button', { name: 'My PRD' }) !== null).toBe(editable))
      expect(screen.getAllByText('My PRD').length).toBeGreaterThan(0)
    })

  it('asks for available-transitions once for a Post, though two controls show them', async () => {
    viewOverride = MARKETING
    ISSUE = { ...ISSUE, status: 'DRAFT', workflow: 'MARKETING' }
    await renderView()
    await waitFor(() => expect(getUrls.some((u) => u.includes('/available-transitions'))).toBe(true))
    expect(getUrls.filter((u) => u.includes('/available-transitions'))).toHaveLength(1)
    // Settled: the readiness check and the destinations read are not re-asked on mount either.
    await new Promise((r) => setTimeout(r, 50))
    expect(getUrls.filter((u) => u.includes('/publish-preflight'))).toHaveLength(1)
    expect(getUrls.filter((u) => u.endsWith('/work-items/wi-1/publish-targets'))).toHaveLength(1)
  })

  it('deletes the item after a confirmation that says what it means, then returns to the list', async () => {
    await renderView()
    await userEvent.click(screen.getByRole('button', { name: 'Delete this prd' }))
    // Nothing is gone yet: the confirmation is up and names the consequence.
    expect(apiDelete).not.toHaveBeenCalledWith(expect.stringContaining('/work-items/wi-1'), expect.anything())
    // (The test's Modal stub renders the title but not the description.)
    expect(await screen.findByText('Delete this prd?')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))

    // The single-post delete is the explicit, confirmed one: it states the post may be live.
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith(expect.stringMatching(/\/work-items\/wi-1\?confirmLive=true$/), 'token'))
    await waitFor(() => expect(pushSpy).toHaveBeenCalledWith(expect.stringContaining('/app/projects/proj-1/engineering/prds')))
  })

  it('shows a quiet notice and a Retry when the member/role lookup fails, and clears it on success', async () => {
    failMembers = true
    await renderView()

    expect(await screen.findByText('Couldn’t load your role, so some actions are hidden.')).toBeInTheDocument()

    failMembers = false
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() =>
      expect(screen.queryByText('Couldn’t load your role, so some actions are hidden.')).not.toBeInTheDocument()
    )
  })

  it('shows a quiet notice and a Retry when the reviews fail to load, and clears it on success', async () => {
    failReviews = true
    await renderView()

    expect(await screen.findByText('Couldn’t load the reviews.')).toBeInTheDocument()

    failReviews = false
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(screen.queryByText('Couldn’t load the reviews.')).not.toBeInTheDocument())
  })

  it('shows no gate-load notices when both loaders succeed', async () => {
    await renderView()
    expect(screen.queryByText('Couldn’t load your role, so some actions are hidden.')).not.toBeInTheDocument()
    expect(screen.queryByText('Couldn’t load the reviews.')).not.toBeInTheDocument()
  })

  it('renders document tabs and switches between them', async () => {
    DOCS = [
      { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one\nline two\nline three' },
      { id: 'doc-2', filename: 'design.md', contentType: 'text/markdown', content: 'design content here' },
    ]
    await renderView()

    expect(await screen.findByText('line one', { exact: false })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /prd\.md/i })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /design\.md/i })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: /design\.md/i }))
    expect(await screen.findByText('design content here')).toBeInTheDocument()
  })

  it('shows unresolved comment counts on the document tabs so you can see which doc was commented on', async () => {
    DOCS = [
      { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one\nline two' },
      { id: 'doc-2', filename: 'design.md', contentType: 'text/markdown', content: 'design content' },
    ]
    COMMENTS = [
      {
        id: 'c1',
        documentId: 'doc-2',
        authorId: 'user-2',
        authorName: 'Rita',
        content: 'needs work',
        lineNumber: 1,
        createdAt: '2026-07-11T00:00:00Z',
        replies: [],
      },
      {
        id: 'c2',
        documentId: 'doc-2',
        authorId: 'user-2',
        authorName: 'Rita',
        content: 'and this',
        lineNumber: 2,
        createdAt: '2026-07-11T01:00:00Z',
        replies: [],
      },
      {
        id: 'c3',
        documentId: 'doc-2',
        authorId: 'user-2',
        authorName: 'Rita',
        content: 'already handled',
        lineNumber: 2,
        createdAt: '2026-07-11T02:00:00Z',
        resolvedAt: '2026-07-12T00:00:00Z',
        replies: [],
      },
    ]
    await renderView()

    // Resolved comments don't count — only the two open ones.
    expect(await screen.findByRole('tab', { name: /design\.md, 2 unresolved comments/i })).toBeInTheDocument()
    // The uncommented tab stays a bare filename.
    expect(screen.getByRole('tab', { name: /^prd\.md$/i })).toBeInTheDocument()
  })

  it('counts replies in a document tab and the Activity tab, as "Comments · N" does', async () => {
    const reply = (id: string) => ({ id, authorId: 'user-3', authorName: 'Alex', content: 'agreed', createdAt: '2026-07-11T03:00:00Z' })
    DOCS = [
      { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one\nline two' },
      { id: 'doc-2', filename: 'design.md', contentType: 'text/markdown', content: 'design content' },
    ]
    COMMENTS = [
      { id: 'c1', documentId: 'doc-2', authorId: 'user-2', authorName: 'Rita', content: 'needs work', lineNumber: 1,
        createdAt: '2026-07-11T00:00:00Z', replies: [reply('r1'), reply('r2')] },
      { id: 'c2', documentId: 'doc-2', authorId: 'user-2', authorName: 'Rita', content: 'and this', lineNumber: 2,
        createdAt: '2026-07-11T01:00:00Z', replies: [] },
      { id: 'c3', documentId: 'doc-1', authorId: 'user-2', authorName: 'Rita', content: 'overall thoughts',
        createdAt: '2026-07-11T02:00:00Z', replies: [reply('r3')] },
    ]
    await renderView()

    // Two threads on design.md, one with two replies: four comments.
    expect(await screen.findByRole('tab', { name: /design\.md, 4 unresolved comments/i })).toBeInTheDocument()
    // One item-level thread with a reply: two comments.
    expect(screen.getByRole('tab', { name: /activity, 2 unresolved comments/i })).toBeInTheDocument()
  })

  it('counts item-level comments on the Activity tab', async () => {
    COMMENTS = [
      {
        id: 'c1',
        documentId: 'doc-1',
        authorId: 'user-2',
        authorName: 'Rita',
        content: 'overall thoughts',
        createdAt: '2026-07-11T00:00:00Z',
        replies: [],
      },
    ]
    await renderView()

    expect(await screen.findByRole('tab', { name: /activity, 1 unresolved comment/i })).toBeInTheDocument()
  })

  it('shows a single empty state when there are no documents', async () => {
    DOCS = []
    await renderView()

    const matches = await screen.findAllByText(/no documents yet/i)
    expect(matches).toHaveLength(1)
  })

  it('changes status from the properties panel', async () => {
    await renderView()
    const panel = within(screen.getByTestId('properties-panel'))

    await userEvent.click(await panel.findByRole('button', { name: /in review/i }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /approve & close/i }))

    await waitFor(() => {
      expect(apiPatch).toHaveBeenCalledWith(
        expect.stringContaining('/work-items/wi-1'),
        { status: 'DONE' },
        'token'
      )
    })
  })

  it('reassigns from the properties panel', async () => {
    await renderView()
    const panel = within(screen.getByTestId('properties-panel'))

    await userEvent.click(panel.getByRole('button', { name: /reassign, currently ada admin/i }))
    await userEvent.click(await screen.findByText('Cara Creator'))

    await waitFor(() => {
      expect(apiPatch).toHaveBeenCalledWith(
        expect.stringContaining('/work-items/wi-1'),
        { assigneeId: 'user-2' },
        'token'
      )
    })
  })

  it('assigns and unassigns a reviewer from the properties panel', async () => {
    REVIEWERS = []
    await renderView()
    const panel = within(screen.getByTestId('properties-panel'))

    await userEvent.click(panel.getByRole('button', { name: /add reviewer/i }))
    await userEvent.click(await screen.findByText('Rita Reviewer'))

    await waitFor(() => {
      expect(apiPost).toHaveBeenCalledWith(
        expect.stringContaining('/reviewers'),
        { userId: 'user-3' },
        'token'
      )
    })

    await userEvent.click(await within(screen.getByTestId('properties-panel')).findByRole('button', { name: /unassign rita reviewer/i }))
    await waitFor(() => {
      expect(apiDelete).toHaveBeenCalledWith(expect.stringContaining('/reviewers/user-3'), 'token')
    })
  })

  it('posts a selection comment to the unified resource and refreshes the document tab count', async () => {
    DOCS = [
      { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one\nline two', contentHash: 'h1' },
      { id: 'doc-2', filename: 'design.md', contentType: 'text/markdown', content: 'design content' },
    ]
    await renderView()
    expect(screen.getByRole('tab', { name: /^prd\.md$/i })).toBeInTheDocument()

    await draftOnText('line one', 'first thoughts')

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith(
        '/api/v2/projects/proj-1/comments',
        expect.objectContaining({
          target: { workItemId: 'wi-1', documentId: 'doc-1' },
          content: 'first thoughts',
          anchor: expect.objectContaining({ exact: 'line one' }),
          documentHash: 'h1',
        }),
        'token'
      )
    )
    expect(await screen.findByRole('tab', { name: /prd\.md, 1 unresolved comment/i })).toBeInTheDocument()
  })

  it('renders the comment popover within the document container, not viewport-fixed', async () => {
    await renderView()
    const md = screen.getByTestId('markdown')
    const node = md.firstChild as Text
    window.getSelection()!.setBaseAndExtent(node, 0, node, 8)
    fireEvent.mouseUp(md)
    fireEvent.click(await screen.findByRole('button', { name: 'Comment on selection' }))

    const popover = await screen.findByTestId('comment-popover')
    expect(popover.className).toContain('absolute')
    expect(popover.className).not.toContain('fixed')
  })

  it('interleaves and sorts comments and reviews on the Activity tab', async () => {
    COMMENTS = [
      {
        id: 'c1',
        documentId: 'doc-1',
        authorId: 'user-2',
        authorName: 'Cara Creator',
        content: 'earliest comment',
        createdAt: '2026-07-01T00:00:00Z',
        replies: [],
      },
    ]
    REVIEWS = [
      { reviewerId: 'user-1', name: 'Ada Admin', verdict: 'APPROVED', body: 'looks good', submittedAt: '2026-07-05T00:00:00Z' },
    ]
    await renderView()

    // Prefix match: the tab's accessible name also carries an unresolved comment count when it has one.
    await userEvent.click(screen.getByRole('tab', { name: /^Activity/ }))

    const rows = await screen.findAllByTestId(/^activity-/)
    expect(rows).toHaveLength(2)
    // Newest first: the review (Jul 5) before the comment (Jul 1).
    expect(rows[0]).toHaveTextContent('looks good')
    expect(rows[1]).toHaveTextContent('earliest comment')
  })

  it('registers a Work item palette group and unregisters it on unmount', async () => {
    const { unmount } = await renderView()

    expect(registerSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        group: 'Work item',
        actions: expect.arrayContaining([
          expect.objectContaining({ id: 'wi-change-status' }),
          expect.objectContaining({ id: 'wi-assign' }),
          expect.objectContaining({ id: 'wi-start-review' }),
        ]),
      })
    )

    unmount()
    expect(unregisterSpy).toHaveBeenCalled()
  })

  describe('batch review mode', () => {
    it('holds a drafted comment as pending instead of posting it, then submits comments + verdict together', async () => {
      await renderView()

      await userEvent.click(screen.getByRole('button', { name: /start review/i }))
      const bar = within(await screen.findByTestId('review-bar'))
      expect(bar.getByText(/reviewing — 0 pending comments/i)).toBeInTheDocument()

      // Draft a comment on line 1 — held client-side, not posted.
      await draftOnText('line one', 'please fix this')

      expect(apiPost).not.toHaveBeenCalledWith(expect.stringContaining('/comments'), expect.anything(), expect.anything())
      expect(within(screen.getByTestId('review-bar')).getByText(/reviewing — 1 pending comment/i)).toBeInTheDocument()

      // Submitting Approve posts the pending comment, then the review, then leaves review mode.
      await userEvent.click(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Approve' }))

      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith(
          expect.stringContaining('/comments'),
          expect.objectContaining({
            target: { workItemId: 'wi-1', documentId: 'doc-1' },
            content: 'please fix this',
            anchor: expect.objectContaining({ exact: 'line one' }),
          }),
          'token'
        )
      })
      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith(
          expect.stringContaining('/reviews'),
          expect.objectContaining({ verdict: 'APPROVED' }),
          'token'
        )
      })
      await waitFor(() => {
        expect(screen.queryByTestId('review-bar')).not.toBeInTheDocument()
      })
      expect(toastSuccessSpy).toHaveBeenCalled()
      // The verdict moved the item; the page re-read it rather than waiting for a reload.
      expect((await screen.findAllByText('Done')).length).toBeGreaterThan(0)
    })

    it('persists the in-progress review draft across a remount', async () => {
      const { unmount } = await renderView()
      await userEvent.click(screen.getByRole('button', { name: /start review/i }))
      await draftOnText('line one', 'draft across remount')
      expect(within(screen.getByTestId('review-bar')).getByText(/1 pending comment/i)).toBeInTheDocument()

      unmount()

      await renderView()
      const bar = within(await screen.findByTestId('review-bar'))
      expect(bar.getByText(/reviewing — 1 pending comment/i)).toBeInTheDocument()
    })

    it('cancel discards pending comments after a confirm when any are drafted', async () => {
      await renderView()
      await userEvent.click(screen.getByRole('button', { name: /start review/i }))
      await draftOnText('line one', 'about to discard')

      await userEvent.click(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Cancel' }))
      const modal = within(await screen.findByTestId('modal'))
      expect(modal.getByText(/discard pending comments/i)).toBeInTheDocument()

      // "Keep reviewing" backs out without discarding.
      await userEvent.click(modal.getByRole('button', { name: /keep reviewing/i }))
      expect(screen.queryByTestId('modal')).not.toBeInTheDocument()
      expect(screen.getByTestId('review-bar')).toBeInTheDocument()

      await userEvent.click(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Cancel' }))
      await userEvent.click(within(await screen.findByTestId('modal')).getByRole('button', { name: /^discard$/i }))

      expect(screen.queryByTestId('review-bar')).not.toBeInTheDocument()
      expect(localStorage.getItem('wi_review_wi-1_user-1')).toBeNull()
    })

    it('scopes the persisted draft key to the signed-in user', async () => {
      await renderView()
      await userEvent.click(screen.getByRole('button', { name: /start review/i }))
      await draftOnText('line one', 'scoped draft')

      const raw = localStorage.getItem('wi_review_wi-1_user-1')
      expect(raw).not.toBeNull()
      expect(JSON.parse(raw!)).toMatchObject({ version: 1, active: true })
      // Never under the old unscoped key — a shared browser must not leak drafts across accounts.
      expect(localStorage.getItem('wi_review_wi-1')).toBeNull()
    })

    it('ignores a malformed persisted draft instead of crashing', async () => {
      localStorage.setItem('wi_review_wi-1_user-1', JSON.stringify({ not: 'a valid draft' }))
      await renderView()
      expect(screen.queryByTestId('review-bar')).not.toBeInTheDocument()
    })

    it('discards a persisted draft and toasts when the current state no longer allows review', async () => {
      // The user is no longer an assigned reviewer, so the restored draft is no longer eligible.
      REVIEWERS = []
      localStorage.setItem(
        'wi_review_wi-1_user-1',
        JSON.stringify({
          version: 1,
          active: true,
          pending: [{ localId: 'p1', documentId: 'doc-1', lineNumber: 1, content: 'stale' }],
        })
      )
      await renderView()

      expect(screen.queryByTestId('review-bar')).not.toBeInTheDocument()
      await waitFor(() => {
        expect(toastErrorSpy).toHaveBeenCalledWith(expect.stringMatching(/discarded.*moved on/i))
      })
      expect(localStorage.getItem('wi_review_wi-1_user-1')).toBeNull()
    })

    it('drops a draft comment referencing a document that no longer exists, on hydration', async () => {
      localStorage.setItem(
        'wi_review_wi-1_user-1',
        JSON.stringify({
          version: 1,
          active: true,
          pending: [
            { localId: 'p1', documentId: 'doc-1', lineNumber: 1, content: 'still valid' },
            { localId: 'p2', documentId: 'doc-gone', lineNumber: 1, content: 'orphaned' },
          ],
        })
      )
      await renderView()

      const bar = within(await screen.findByTestId('review-bar'))
      expect(bar.getByText(/reviewing — 1 pending comment/i)).toBeInTheDocument()
      await waitFor(() => {
        expect(toastErrorSpy).toHaveBeenCalledWith(expect.stringMatching(/1 draft comment.*discarded/i))
      })
    })

    it('drops stale drafts at submit time too, without blocking the ones that are still valid', async () => {
      // Two older line drafts restored from storage (new drafts are quote drafts); line 3 is valid now.
      DOCS = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one\nline two\nline three' }]
      localStorage.setItem(
        'wi_review_wi-1_user-1',
        JSON.stringify({
          version: 1,
          active: true,
          pending: [
            { localId: 'p1', documentId: 'doc-1', lineNumber: 1, content: 'valid draft' },
            { localId: 'p2', documentId: 'doc-1', lineNumber: 3, content: 'about to go stale' },
          ],
        })
      )
      await renderView()
      await screen.findByTestId('review-bar')

      // The doc shrinks to one line before submit — the already-fetched `documents` state holds this
      // exact object, so mutating it in place (as a real edit-out-from-under-the-draft would look,
      // once refetched) is enough; no extra refetch plumbing needed for the test.
      DOCS[0].content = 'line one'

      await userEvent.click(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Approve' }))

      await waitFor(() => {
        expect(toastErrorSpy).toHaveBeenCalledWith(expect.stringMatching(/1 draft comment.*discarded/i))
      })
      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith(
          expect.stringContaining('/comments'),
          expect.objectContaining({ content: 'valid draft' }),
          'token'
        )
      })
      expect(apiPost).not.toHaveBeenCalledWith(
        expect.stringContaining('/comments'),
        expect.objectContaining({ content: 'about to go stale' }),
        'token'
      )
      await waitFor(() => {
        expect(screen.queryByTestId('review-bar')).not.toBeInTheDocument()
      })
    })

    it('shows why the review failed in the bar: the partial comment failure message', async () => {
      await renderView()
      await userEvent.click(screen.getByRole('button', { name: /start review/i }))
      await draftOnText('line one', 'will not post')

      const originalPost = apiPost.getMockImplementation()!
      apiPost.mockImplementation(async (url: string, body: Record<string, unknown>, token?: string) => {
        if (url.includes('/comments')) throw new Error('boom')
        return originalPost(url, body, token)
      })

      await userEvent.click(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Approve' }))

      const alert = await within(screen.getByTestId('review-bar')).findByRole('alert')
      expect(alert).toHaveTextContent("1 of 1 comment failed to post — they're still pending")
      expect(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Retry' })).toBeInTheDocument()
      apiPost.mockImplementation(originalPost)
    })

    it('clears succeeded comments from pending even when the verdict POST fails, so a retry cannot double-post', async () => {
      await renderView()
      await userEvent.click(screen.getByRole('button', { name: /start review/i }))
      await draftOnText('line one', 'about to succeed')

      const originalPost = apiPost.getMockImplementation()!
      apiPost.mockImplementation(async (url: string, body: Record<string, unknown>, token?: string) => {
        if (url.includes('/reviews')) throw new Error('verdict rejected')
        return originalPost(url, body, token)
      })

      await userEvent.click(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Approve' }))

      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith(expect.stringContaining('/comments'), expect.anything(), 'token')
      })
      // The bar survives the failed verdict POST, but with the already-posted comment cleared out —
      // otherwise a retry would resubmit it alongside the verdict.
      await waitFor(() => {
        expect(within(screen.getByTestId('review-bar')).getByText(/reviewing — 0 pending comments/i)).toBeInTheDocument()
      })

      apiPost.mockImplementation(originalPost)
      const postCallsBefore = apiPost.mock.calls.filter((c) => (c[0] as string).includes('/comments')).length
      await userEvent.click(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Approve' }))
      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith(expect.stringContaining('/reviews'), expect.anything(), 'token')
      })
      const postCallsAfter = apiPost.mock.calls.filter((c) => (c[0] as string).includes('/comments')).length
      expect(postCallsAfter).toBe(postCallsBefore)
    })
  })

  describe('single status control + edit-pending prefill', () => {
    it('renders exactly one interactive status control (the properties panel owns it)', async () => {
      await renderView()
      expect(await screen.findAllByRole('button', { name: /in review/i })).toHaveLength(1)
    })

    it('reopens a pending comment with its existing text instead of blank', async () => {
      await renderView()
      await userEvent.click(screen.getByRole('button', { name: /start review/i }))
      await draftOnText('line one', 'edit me later')

      const card = document.querySelector('[data-comment-id^="draft:"]') as HTMLElement
      fireEvent.pointerDown(within(card).getByRole('button', { name: 'More actions' }), { button: 0, ctrlKey: false })
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }))

      expect(screen.getByDisplayValue('edit me later')).toBeInTheDocument()
    })
  })

  describe('creator byline', () => {
    it('resolves a human creator by member id', async () => {
      ISSUE = { ...ISSUE, createdBy: 'user-2', createdByLabel: undefined }
      await renderView()
      expect(await screen.findByText(/created by cara creator/i)).toBeInTheDocument()
    })

    it('falls back to createdByLabel for an agent-created item with no createdBy', async () => {
      ISSUE = { ...ISSUE, createdBy: undefined, createdByLabel: 'Agent (ceo)' }
      await renderView()
      expect(await screen.findByText(/created by agent \(ceo\)/i)).toBeInTheDocument()
    })
  })

  describe('the tab bar is never a one-way trip', () => {
    it('offers a content tab when there are no documents, so Activity can be left', async () => {
      // With no documents there were no document tabs, so Activity was the only one on the bar — and the
      // caption, media and accounts all hide on Activity. Clicking it stranded you with nothing to click.
      DOCS = []
      await renderView()

      // Named after the Workflow's noun, so it reads as the thing itself.
      await waitFor(() => expect(screen.getByRole('tab', { name: 'PRD' })).toBeInTheDocument())

      await userEvent.click(screen.getByRole('tab', { name: /Activity/ }))
      expect(screen.getByRole('tab', { name: 'PRD' })).toBeInTheDocument()

      await userEvent.click(screen.getByRole('tab', { name: 'PRD' }))
      await waitFor(() =>
        expect(screen.getByRole('tab', { name: 'PRD' })).toHaveAttribute('aria-selected', 'true')
      )
    })
  })

  describe('reviewing a Work Item with no documents', () => {
    it('offers Approve and Request changes in the header instead of Start review', async () => {
      DOCS = []
      await renderView()

      expect(await screen.findByRole('button', { name: 'Approve' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Request changes' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: /start review/i })).not.toBeInTheDocument()
    })

    it('records an approval straight from the header', async () => {
      DOCS = []
      await renderView()

      await userEvent.click(await screen.findByRole('button', { name: 'Approve' }))

      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith(
          expect.stringContaining('/reviews'),
          expect.objectContaining({ verdict: 'APPROVED' }),
          'token'
        )
      })
      expect(screen.queryByTestId('review-bar')).not.toBeInTheDocument()
    })

    it('asks what needs to change, and submits it as the verdict body', async () => {
      DOCS = []
      await renderView()

      await userEvent.click(await screen.findByRole('button', { name: 'Request changes' }))
      const modal = await screen.findByTestId('modal')
      expect(within(modal).getByText('What needs to change?')).toBeInTheDocument()

      const submit = within(modal).getByRole('button', { name: 'Request changes' })
      expect(submit).toBeDisabled()

      await userEvent.type(within(modal).getByLabelText(/what needs to change/i), 'Fix the caption')
      expect(submit).toBeEnabled()
      await userEvent.click(submit)

      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith(
          expect.stringContaining('/reviews'),
          expect.objectContaining({ verdict: 'CHANGES_REQUESTED', body: 'Fix the caption' }),
          'token'
        )
      })
    })

    it('keeps Start review and the ReviewBar for a Work Item that has documents', async () => {
      await renderView()
      expect(screen.getByRole('button', { name: /start review/i })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument()
    })
  })
})

describe('a Post on a publishing Workflow', () => {
  function asPost(status = 'DRAFT') {
    viewOverride = MARKETING
    DOCS = []
    ISSUE = { ...ISSUE, title: 'Weeknight lemon chicken', status, workflow: 'MARKETING', description: 'Crispy in 20 minutes.' }
    PUBLISH_SELECTION = [
      { id: 't-fb', workItemId: 'wi-1', platform: 'facebook', connectorId: 'meta', connectionId: 'fb', label: 'Rexipe', lane: 'NATIVE', state: 'PENDING' },
    ]
  }

  async function renderPost() {
    const utils = render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="MARKETING" />)
    await screen.findByText('Weeknight lemon chicken')
    return utils
  }

  it('reads destinations first, then the content, with the schedule in the panel and not in the rail', async () => {
    asPost()
    await renderPost()
    const panel = await screen.findByTestId('destinations-panel')
    const content = screen.getByTestId('post-content')
    expect(panel.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await within(panel).findByText('Rexipe')
    expect(within(panel).getByTestId('schedule-line')).toHaveTextContent('Not scheduled')
    const rail = screen.getByTestId('properties-panel')
    expect(within(rail).queryByText('Schedule')).not.toBeInTheDocument()
    expect(within(rail).getByText('Status')).toBeInTheDocument()
    expect(within(content).getByText('Crispy in 20 minutes.')).toBeInTheDocument()
    expect(within(content).getByTestId('post-media')).toBeInTheDocument()
  })

  it('offers one primary move and a More menu in the header, and no old cards', async () => {
    asPost()
    await renderPost()
    const actions = await screen.findByTestId('post-header-actions')
    expect(await within(actions).findByRole('button', { name: 'Submit for review' })).toBeInTheDocument()
    expect(within(actions).getByRole('button', { name: 'More actions' })).toBeInTheDocument()
    expect(screen.queryByText('Publishing to')).not.toBeInTheDocument()
    expect(screen.queryByText('Performance')).not.toBeInTheDocument()
  })

  it('puts a Post-level blocker in the panel header and a row’s own under its row', async () => {
    asPost()
    PREFLIGHT = {
      ...PREFLIGHT,
      ready: false,
      blockers: [
        { code: 'NO_MEDIA', message: 'Add at least one image or video', targetId: null },
        { code: 'FIRE_TIME_TOO_SOON', message: 'Facebook (Rexipe) needs 15 minutes', targetId: 't-fb' },
      ],
    }
    await renderPost()
    expect(await screen.findByTestId('publish-readiness')).toHaveTextContent('Add at least one image or video')
    const row = await screen.findByTestId('destination-row-facebook-fb')
    expect(within(row).getByText('Facebook (Rexipe) needs 15 minutes')).toBeInTheDocument()
  })

  it('gives the assigned reviewer Approve / Request changes beside the More menu', async () => {
    asPost('IN_REVIEW')
    PREFLIGHT = { ...PREFLIGHT, nextTransition: { to: 'APPROVED', label: 'Approve', requiresReview: true } }
    await renderPost()
    const actions = await screen.findByTestId('post-header-actions')
    expect(await within(actions).findByRole('button', { name: 'Approve' })).toBeInTheDocument()
    expect(within(actions).getByRole('button', { name: 'Request changes' })).toBeInTheDocument()
    expect(await screen.findByText(/Locked while this post is in review/)).toBeInTheDocument()
  })

  describe('slide text edits carried onto the Post', () => {
    const frame = {
      id: 'a1', issueId: 'wi-1', type: 'facebook_post', label: 'Slide 1', kind: 'file', ref: 'r1', done: false, createdAt: '', updatedAt: '',
      uploadStatus: 'UPLOADED', contentType: 'image/png', width: 1080, height: 1920, previewUrl: 'https://s/a1.png',
      creativeFrameId: 'f1', creativeId: 'cr-1', creativeDisplayId: '158a', placementKey: '9x16', sequenceIndex: 0,
    }
    const change = (over: Record<string, unknown> = {}) => ({
      id: 'chg-1', creativeId: 'cr-1', creativeDisplayId: '158a', revisionId: 'rev-1', source: 'EDITOR', actorName: 'Ada Admin',
      reviewRoundBefore: 1, reviewRoundAfter: 2, createdAt: '2026-07-10T00:00:00Z',
      textDiff: [{ slide: 3, path: 'texts[0].t', old: 'Save time', new: 'Save money' }], ...over,
    })

    it('shows "Changed since last review" while the change opened the Post’s current round', async () => {
      asPost('IN_REVIEW')
      ISSUE = { ...ISSUE, currentReviewRound: 2 }
      CONTENT_CHANGES = [change()]
      await renderPost()
      const card = await screen.findByTestId('changed-since-review')
      expect(card).toHaveTextContent('Ada Admin changed the text on 158a')
      expect(within(card).getByText('Slide 3 · Text 1')).toBeInTheDocument()
    })

    it('drops the card once the Post is in a later round', async () => {
      asPost('IN_REVIEW')
      ISSUE = { ...ISSUE, currentReviewRound: 3 }
      CONTENT_CHANGES = [change()]
      await renderPost()
      await screen.findByTestId('post-media')
      await waitFor(() => expect(getUrls.some((u) => u.endsWith('/content-changes'))).toBe(true))
      expect(screen.queryByTestId('changed-since-review')).not.toBeInTheDocument()
    })

    it('lists the change on the Activity tab', async () => {
      asPost('IN_REVIEW')
      CONTENT_CHANGES = [change()]
      await renderPost()
      await userEvent.click(screen.getByRole('tab', { name: /^Activity/ }))
      expect(await screen.findByTestId('activity-content-chg-1')).toHaveTextContent('changed the slide text on 158a')
    })

    it('offers the assigned reviewer "Fix text" on an In Review Post from a slideshow Creative', async () => {
      asPost('IN_REVIEW')
      ASSETS = [frame]
      SLIDESHOW_CREATIVE = creativeFixture({ id: 'cr-1' })
      await renderPost()
      expect(await screen.findByTestId('fix-text')).toBeInTheDocument()
    })

    it('does not offer it before review, or to someone who is not a reviewer of the Post', async () => {
      asPost('DRAFT')
      ASSETS = [frame]
      SLIDESHOW_CREATIVE = creativeFixture({ id: 'cr-1' })
      const { unmount } = await renderPost()
      await screen.findByTestId('post-media')
      expect(screen.queryByTestId('fix-text')).not.toBeInTheDocument()
      unmount()

      asPost('IN_REVIEW')
      REVIEWERS = [{ userId: 'user-2', name: 'Cara Creator', email: 'cara@x.com' }]
      await renderPost()
      await screen.findByTestId('post-media')
      expect(screen.queryByTestId('fix-text')).not.toBeInTheDocument()
    })
  })
})

describe('HTML documents', () => {
  const HTML = '<html><body><h1 id="top">Report</h1><p>20 of 26 users</p></body></html>'
  const ANCHOR = { exact: '20 of 26 users', prefix: 'Report', sectionId: 'top' }

  beforeEach(() => {
    vi.clearAllMocks()
    resetFixtures()
    failMembers = false
    failReviews = false
    holdSecondary = false
    getUrls.length = 0
    DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML }]
  })

  it('shows an HTML PRD as the first tab and opens it, though it was created after the markdown documents', async () => {
    DOCS = [
      { id: 'doc-2', filename: 'architecture.md', contentType: 'text/markdown', content: '# Architecture' },
      { id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML },
    ]
    await renderView()

    const prd = await screen.findByRole('tab', { name: /prd\.html/ })
    const other = screen.getByRole('tab', { name: /architecture\.md/ })
    expect(prd.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(prd).toHaveAttribute('aria-selected', 'true')
  })

  describe('review mode', () => {
    it('keeps an anchored draft that has no line number when restoring, and posts its anchor on submit', async () => {
      localStorage.setItem(
        'wi_review_wi-1_user-1',
        JSON.stringify({
          version: 1,
          active: true,
          pending: [{ localId: 'p1', documentId: 'doc-1', anchor: ANCHOR, content: 'anchored draft' }],
        })
      )
      await renderView()

      const bar = within(await screen.findByTestId('review-bar'))
      expect(bar.getByText(/reviewing — 1 pending comment/i)).toBeInTheDocument()
      expect(toastErrorSpy).not.toHaveBeenCalled()
      expect(screen.getByText('anchored draft')).toBeInTheDocument()

      await userEvent.click(bar.getByRole('button', { name: 'Approve' }))
      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith(
          '/api/v2/projects/proj-1/comments',
          { target: { workItemId: 'wi-1', documentId: 'doc-1' }, content: 'anchored draft', anchor: ANCHOR },
          'token'
        )
      })
    })

    it('still drops a draft that has neither a line nor an anchor', async () => {
      localStorage.setItem(
        'wi_review_wi-1_user-1',
        JSON.stringify({
          version: 1,
          active: true,
          pending: [{ localId: 'p1', documentId: 'doc-1', content: 'nowhere' }],
        })
      )
      await renderView()
      expect(screen.queryByTestId('review-bar')).not.toBeInTheDocument()
    })
  })

  describe('document kind and version stamping', () => {
    it('shows PRD.HTML stored as text/markdown in the HTML viewer, and notes.md stored as text/html too', async () => {
      DOCS = [{ id: 'doc-1', filename: 'PRD.HTML', contentType: 'text/markdown', content: HTML }]
      const { container, unmount } = await renderView()
      await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull())
      expect(screen.queryByLabelText('comment gutter')).not.toBeInTheDocument()
      unmount()

      DOCS = [{ id: 'doc-1', filename: 'notes.md', contentType: 'text/html; charset=utf-8', content: HTML }]
      const second = await renderView()
      await waitFor(() => expect(second.container.querySelector('iframe')).not.toBeNull())
    })

    it('keeps the hash a draft was written against, even after the document has changed', async () => {
      DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML, contentHash: 'hash-new' }]
      localStorage.setItem(
        'wi_review_wi-1_user-1',
        JSON.stringify({
          version: 1,
          active: true,
          pending: [
            { localId: 'p1', documentId: 'doc-1', anchor: ANCHOR, content: 'old draft', documentHash: 'hash-old' },
          ],
        })
      )
      await renderView()
      const bar = within(await screen.findByTestId('review-bar'))
      // The draft survives a reload of the persisted state with its hash intact.
      expect(JSON.parse(localStorage.getItem('wi_review_wi-1_user-1')!).pending[0].documentHash).toBe('hash-old')

      await userEvent.click(bar.getByRole('button', { name: 'Approve' }))
      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith(
          expect.stringContaining('/comments'),
          {
            target: { workItemId: 'wi-1', documentId: 'doc-1' },
            content: 'old draft',
            anchor: ANCHOR,
            documentHash: 'hash-old',
          },
          'token'
        )
      })
    })

    it('stamps a markdown quote draft with the displayed version and sends it on submit', async () => {
      DOCS = [
        { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one\nline two', contentHash: 'md-hash' },
      ]
      await renderView()
      await userEvent.click(screen.getByRole('button', { name: /start review/i }))
      await draftOnText('line one', 'line draft')

      expect(JSON.parse(localStorage.getItem('wi_review_wi-1_user-1')!).pending[0]).toMatchObject({
        anchor: { exact: 'line one' },
        documentHash: 'md-hash',
      })
      await userEvent.click(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Approve' }))
      await waitFor(() => {
        expect(apiPost).toHaveBeenCalledWith(
          expect.stringContaining('/comments'),
          expect.objectContaining({
            target: { workItemId: 'wi-1', documentId: 'doc-1' },
            content: 'line draft',
            anchor: expect.objectContaining({ exact: 'line one' }),
            documentHash: 'md-hash',
          }),
          'token'
        )
      })
    })

    it('sends no documentHash when the server did not report one', async () => {
      DOCS = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one', contentHash: null }]
      await renderView()
      await userEvent.click(screen.getByRole('button', { name: /start review/i }))
      await draftOnText('line one', 'no hash')
      await userEvent.click(within(screen.getByTestId('review-bar')).getByRole('button', { name: 'Approve' }))
      await waitFor(() => expect(apiPost).toHaveBeenCalledWith(expect.stringContaining('/comments'), expect.anything(), 'token'))
      const body = apiPost.mock.calls.find((c) => (c[0] as string).includes('/comments'))![1]
      expect(body).not.toHaveProperty('documentHash')
    })
  })

  describe('uploading a document', () => {
    const upload = async (name: string, body = '<p>hi</p>', size?: number) => {
      const file = new File([body], name)
      if (size !== undefined) Object.defineProperty(file, 'size', { value: size })
      fireEvent.change(await screen.findByTestId('document-upload-input'), { target: { files: [file] } })
    }

    it('sends the content type from the extension and shows the new document', async () => {
      await renderView()
      await upload('plan.htm', '<p>plan</p>')
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1))
      expect(apiPut).toHaveBeenCalledWith(
        '/api/v2/projects/proj-1/work-items/wi-1/documents/plan.htm',
        { content: '<p>plan</p>', contentType: 'text/html' },
        'token',
        { 'X-Conductor-Client': 'web' }
      )
      expect(await screen.findByRole('tab', { name: 'plan.htm' })).toHaveAttribute('aria-selected', 'true')

      await upload('notes.md', '# notes')
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2))
      expect(apiPut).toHaveBeenLastCalledWith(
        '/api/v2/projects/proj-1/work-items/wi-1/documents/notes.md',
        { content: '# notes', contentType: 'text/markdown' },
        'token',
        { 'X-Conductor-Client': 'web' }
      )
    })

    it('asks before replacing a document with the same name', async () => {
      await renderView()
      await upload('prd.html', '<p>new</p>')
      const modal = within(await screen.findByTestId('modal'))
      expect(modal.getByText(/replace prd\.html/i)).toBeInTheDocument()
      expect(apiPut).not.toHaveBeenCalled()

      await userEvent.click(modal.getByRole('button', { name: 'Cancel' }))
      expect(apiPut).not.toHaveBeenCalled()

      await upload('prd.html', '<p>new</p>')
      await userEvent.click(within(await screen.findByTestId('modal')).getByRole('button', { name: 'Replace' }))
      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1))
      expect(apiPut.mock.calls[0][1]).toEqual({ content: '<p>new</p>', contentType: 'text/html' })
    })

    describe('when the document changed since the page loaded', () => {
      const PUT_URL = '/api/v2/projects/proj-1/work-items/wi-1/documents/prd.html'
      const apiError = (status: number, currentContentHash?: string) =>
        Object.assign(new Error('changed'), {
          status,
          detail: 'changed',
          ...(currentContentHash ? { extensions: { currentContentHash } } : {}),
        })
      const confirmReplace = async () =>
        userEvent.click(within(await screen.findByTestId('modal')).getByRole('button', { name: 'Replace' }))

      it('sends the hash the page loaded and replaces in one step when unchanged', async () => {
        DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML, contentHash: 'h1' }]
        await renderView()
        await upload('prd.html', '<p>new</p>')
        await confirmReplace()
        await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1))
        expect(apiPut).toHaveBeenCalledWith(
          PUT_URL,
          { content: '<p>new</p>', contentType: 'text/html', baseContentHash: 'h1', documentId: 'doc-1' },
          'token',
          { 'X-Conductor-Client': 'web' }
        )
        await waitFor(() => expect(toastSuccessSpy).toHaveBeenCalledWith('Uploaded prd.html'))
        expect(screen.queryByText('Replace current version')).not.toBeInTheDocument()
      })

      it('replaces nothing, says the document changed, and Replace current version resends with the new hash', async () => {
        DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML, contentHash: 'h1' }]
        apiPut.mockRejectedValueOnce(apiError(409, 'h2'))
        await renderView()
        await upload('prd.html', '<p>new</p>')
        await confirmReplace()

        const modal = within(await screen.findByTestId('modal'))
        expect(modal.getByText(/changed since you opened this page/i)).toBeInTheDocument()
        expect(modal.queryByText(/hash|409|conflict/i)).not.toBeInTheDocument()
        expect(toastSuccessSpy).not.toHaveBeenCalled()
        expect(apiPut).toHaveBeenCalledTimes(1)

        await userEvent.click(modal.getByRole('button', { name: 'Replace current version' }))
        await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2))
        expect(apiPut.mock.calls[1][1]).toEqual({ content: '<p>new</p>', contentType: 'text/html', baseContentHash: 'h2', documentId: 'doc-1' })
        await waitFor(() => expect(toastSuccessSpy).toHaveBeenCalledWith('Uploaded prd.html'))
      })

      it('asks again with the newer hash when it changed a second time', async () => {
        DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML, contentHash: 'h1' }]
        apiPut.mockRejectedValueOnce(apiError(409, 'h2')).mockRejectedValueOnce(apiError(409, 'h3'))
        await renderView()
        await upload('prd.html', '<p>new</p>')
        await confirmReplace()
        await userEvent.click(await screen.findByRole('button', { name: 'Replace current version' }))
        await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2))
        await userEvent.click(await screen.findByRole('button', { name: 'Replace current version' }))
        await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(3))
        expect(apiPut.mock.calls[2][1]).toMatchObject({ baseContentHash: 'h3' })
      })

      it('keeps the current version when the user dismisses', async () => {
        DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML, contentHash: 'h1' }]
        apiPut.mockRejectedValueOnce(apiError(409, 'h2'))
        await renderView()
        await upload('prd.html', '<p>new</p>')
        await confirmReplace()
        await userEvent.click(await screen.findByRole('button', { name: 'Keep current version' }))
        expect(screen.queryByTestId('modal')).not.toBeInTheDocument()
        expect(apiPut).toHaveBeenCalledTimes(1)
      })

      it('treats a document created by someone else since load (no hash sent, refused) like a change', async () => {
        await renderView()
        apiPut.mockImplementationOnce(async () => {
          DOCS = [...DOCS, { id: 'doc-9', filename: 'extra.html', contentType: 'text/html', content: 'x', contentHash: 'live' }]
          throw apiError(428)
        })
        await upload('extra.html', '<p>mine</p>')
        const modal = within(await screen.findByTestId('modal'))
        expect(apiPut.mock.calls[0][1]).toEqual({ content: '<p>mine</p>', contentType: 'text/html' })
        await userEvent.click(modal.getByRole('button', { name: 'Replace current version' }))
        await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2))
        expect(apiPut.mock.calls[1][1]).toEqual({ content: '<p>mine</p>', contentType: 'text/html', baseContentHash: 'live', documentId: 'doc-9' })
      })

      it('creates the document again, without a hash, when it was deleted since the page loaded', async () => {
        DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML, contentHash: 'h1' }]
        apiPut.mockRejectedValueOnce(apiError(409))
        await renderView()
        await upload('prd.html', '<p>new</p>')
        await confirmReplace()
        await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2))
        expect(apiPut.mock.calls[1][1]).toEqual({ content: '<p>new</p>', contentType: 'text/html' })
        await waitFor(() => expect(toastSuccessSpy).toHaveBeenCalledWith('Uploaded prd.html'))
        expect(screen.queryByTestId('modal')).not.toBeInTheDocument()
      })

      describe('when the document was renamed since the page loaded (COND-193)', () => {
        const renamedMeanwhile = () => apiPut.mockImplementationOnce(async () => {
          DOCS = [{ id: 'doc-1', filename: 'final.html', contentType: 'text/html', content: HTML, contentHash: 'h2' }]
          throw Object.assign(new Error('renamed'), {
            status: 409, detail: 'renamed', extensions: { currentFilename: 'final.html' },
          })
        })

        it('does not create a duplicate under the old name: it asks, naming the new one, and replaces there on request', async () => {
          DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML, contentHash: 'h1' }]
          renamedMeanwhile()
          await renderView()
          await upload('prd.html', '<p>new</p>')
          await confirmReplace()

          const modal = within(await screen.findByTestId('modal'))
          expect(modal.getByText(/renamed to final\.html/i)).toBeInTheDocument()
          expect(apiPut).toHaveBeenCalledTimes(1)
          // The upload says which document it overwrites, so a name taken by another document cannot be written to.
          expect(apiPut.mock.calls[0][1]).toMatchObject({ baseContentHash: 'h1', documentId: 'doc-1' })

          await userEvent.click(modal.getByRole('button', { name: 'Replace current version' }))
          await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2))
          expect(apiPut.mock.calls[1][0]).toBe('/api/v2/projects/proj-1/work-items/wi-1/documents/final.html')
          expect(apiPut.mock.calls[1][1]).toEqual({ content: '<p>new</p>', contentType: 'text/html', baseContentHash: 'h2', documentId: 'doc-1' })
          expect(DOCS.map((d) => d.filename)).toEqual(['final.html'])
        })

        it('keeping the current version writes nothing more', async () => {
          DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML, contentHash: 'h1' }]
          renamedMeanwhile()
          await renderView()
          await upload('prd.html', '<p>new</p>')
          await confirmReplace()
          await userEvent.click(await screen.findByRole('button', { name: 'Keep current version' }))
          expect(apiPut).toHaveBeenCalledTimes(1)
        })
      })

      it('drops the pending upload, and sends nothing, when another Work Item is shown', async () => {
        DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML, contentHash: 'h1' }]
        apiPut.mockRejectedValueOnce(apiError(409, 'h2'))
        const { rerender } = await renderView()
        await upload('prd.html', '<p>new</p>')
        await confirmReplace()
        await screen.findByRole('button', { name: 'Replace current version' })

        rerender(<WorkItemDetailView projectId="proj-1" workItemId="wi-2" slug="ENGINEERING" />)

        await waitFor(() => expect(getUrls.some((u) => u.includes('/work-items/wi-2'))).toBe(true))
        await screen.findByText('My PRD')
        await new Promise((r) => setTimeout(r, 50))
        expect(screen.queryByRole('button', { name: 'Replace current version' })).not.toBeInTheDocument()
        expect(apiPut).toHaveBeenCalledTimes(1)
      })

      it('holds the new hash after an upload, so a second upload does not clash with the first', async () => {
        DOCS = [{ id: 'doc-1', filename: 'prd.html', contentType: 'text/html', content: HTML, contentHash: 'h1' }]
        apiPut.mockImplementationOnce(async () => {
          Object.assign(DOCS[0], { content: '<p>new</p>', contentHash: 'h2' })
          return undefined
        })
        await renderView()
        await upload('prd.html', '<p>new</p>')
        await confirmReplace()
        await waitFor(() => expect(toastSuccessSpy).toHaveBeenCalledTimes(1))
        await upload('prd.html', '<p>newer</p>')
        await confirmReplace()
        await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2))
        expect(apiPut.mock.calls[1][1]).toMatchObject({ baseContentHash: 'h2' })
      })
    })

    it('rejects a file over 5 MB with an inline message and sends nothing', async () => {
      await renderView()
      await upload('huge.html', 'x', 5 * 1024 * 1024 + 1)
      expect(await screen.findByText(/over 5 MB/i)).toHaveAttribute('role', 'alert')
      expect(apiPut).not.toHaveBeenCalled()
    })

    it('rejects other file types', async () => {
      await renderView()
      await upload('photo.png')
      expect(await screen.findByText(/\.html, \.htm and \.md/)).toHaveAttribute('role', 'alert')
      expect(apiPut).not.toHaveBeenCalled()
    })

    it('is not offered to a reviewer', async () => {
      const original = MEMBERS[0].role
      MEMBERS[0].role = 'REVIEWER'
      try {
        await renderView()
        await screen.findByRole('tab', { name: 'prd.html' })
        await new Promise((r) => setTimeout(r, 50)) // let the role read settle
        expect(screen.queryByTestId('document-upload-input')).not.toBeInTheDocument()
      } finally {
        MEMBERS[0].role = original
      }
    })
  })
})

describe('reading a document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetFixtures()
    failMembers = false
    failReviews = false
    holdSecondary = false
    getUrls.length = 0
    DOCS = [
      { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one\nline two' },
      { id: 'doc-2', filename: 'design.md', contentType: 'text/markdown', content: 'design content here' },
    ]
  })

  it('gives a document the full width of the main column, not the 45rem reading cap', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    const panel = document.getElementById('wi-tabpanel-main')!
    expect(panel.firstElementChild!.className).toContain('max-w-none')
    expect(panel.firstElementChild!.className).not.toContain('max-w-[45rem]')
  })

  it('opens the document in full view, switches documents there, and closes with Escape', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })

    await userEvent.click(screen.getByRole('button', { name: 'Full view' }))
    const dialog = screen.getByRole('dialog', { name: 'prd.md, full view' })
    expect(within(dialog).getByText('line one', { exact: false })).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')
    // The document is shown once: the page behind points at full view instead of rendering it again.
    expect(screen.getAllByText('line one', { exact: false })).toHaveLength(1)

    await userEvent.click(within(dialog).getByRole('tab', { name: /design\.md/ }))
    expect(await within(screen.getByRole('dialog')).findByText('design content here')).toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.body.style.overflow).toBe('')
    expect(screen.getByText('design content here')).toBeInTheDocument()
  })

  it('closes full view from its Exit button', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    await userEvent.click(screen.getByRole('button', { name: 'Full view' }))
    await userEvent.click(screen.getByRole('button', { name: 'Exit full view' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('walks the document tabs and then Activity with the arrow keys', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    screen.getByRole('tab', { name: /^prd\.md/ }).focus()

    await userEvent.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: /^design\.md/ })).toHaveFocus()
    expect(await screen.findByText('design content here')).toBeInTheDocument()

    // A PRD has a Plan tab between its documents and Activity.
    await userEvent.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: 'Plan' })).toHaveFocus()
    expect(await screen.findByText(/No plan yet/)).toBeInTheDocument()

    await userEvent.keyboard('{ArrowRight}')
    expect(screen.getByRole('tab', { name: /^Activity/ })).toHaveFocus()
    expect(screen.getByRole('tab', { name: /^Activity/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('offers the Plan tab to a PRD or an item with children, and to nothing else', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    expect(screen.getByRole('tab', { name: 'Plan' })).toBeInTheDocument()
  })

  it('offers no Plan tab on a plain item', async () => {
    ISSUE = { ...ISSUE, type: 'TASK', childCount: 0 }
    await renderView()
    await screen.findByText('line one', { exact: false })
    expect(screen.queryByRole('tab', { name: 'Plan' })).not.toBeInTheDocument()
  })

  it('shows the parent id in the breadcrumb of a child', async () => {
    ISSUE = { ...ISSUE, type: 'TASK', parentWorkItemId: 'wi-parent' }
    await renderView()
    expect(await screen.findByRole('link', { name: '↳ COND-42' })).toHaveAttribute('href', expect.stringContaining('/issues/wi-parent'))
  })

  it('drops the parent crumb and shows an inline error when the parent cannot be loaded', async () => {
    ISSUE = { ...ISSUE, type: 'TASK', parentWorkItemId: 'wi-broken' }
    await renderView()
    expect(await screen.findByText('Could not load the parent.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Loading parent')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /↳/ })).not.toBeInTheDocument()
  })

  it('fetches the parent once for the crumb and the Parent section together', async () => {
    ISSUE = { ...ISSUE, type: 'TASK', parentWorkItemId: 'wi-parent' }
    await renderView()
    await screen.findByRole('link', { name: '↳ COND-42' })
    expect(getUrls.filter((u) => u.endsWith('/work-items/wi-parent'))).toHaveLength(1)
  })

  it('links the Workflow crumb normally, and drops it for a child whose Workflow is hidden', async () => {
    ISSUE = { ...ISSUE, type: 'TASK', parentWorkItemId: 'wi-parent' }
    const { unmount } = await renderView()
    expect(await screen.findByRole('link', { name: /^prds?$/i })).toBeInTheDocument()
    unmount()

    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" hiddenWorkflow />)
    expect(await screen.findByRole('link', { name: '↳ COND-42' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /^prds?$/i })).not.toBeInTheDocument()
  })

  it('labels the full view document panel by its tab', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    await userEvent.click(screen.getByRole('button', { name: 'Full view' }))
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('tabpanel', { name: /^prd\.md/ })).toBeInTheDocument()
  })

  it('puts Full view in the document, not the tab bar, and moves focus to Exit in the same corner', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    const tablist = screen.getByRole('tablist', { name: 'Work item content' })
    expect(within(tablist.parentElement!).queryByRole('button', { name: 'Full view' })).not.toBeInTheDocument()
    const panel = document.getElementById('wi-tabpanel-main')!
    await userEvent.click(within(panel).getByRole('button', { name: 'Full view' }))

    const dialog = screen.getByRole('dialog')
    const exit = within(dialog).getByRole('button', { name: 'Exit full view' })
    expect(exit).toHaveFocus()
    // Exit lives in the document's corner, so the header doesn't repeat it.
    expect(within(dialog).getAllByRole('button', { name: 'Exit full view' })).toHaveLength(1)

    await userEvent.click(exit)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Full view' })).toHaveFocus()
  })

  it('opens full view with F, but not while typing', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    const field = document.createElement('textarea')
    document.body.appendChild(field)
    field.focus()
    await userEvent.keyboard('f')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    field.remove()

    await userEvent.keyboard('f')
    expect(screen.getByRole('dialog', { name: 'prd.md, full view' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('ignores F on the Activity tab', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    await userEvent.click(screen.getByRole('tab', { name: /activity/i }))
    await userEvent.keyboard('f')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('offers no full view on the Activity tab', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    await userEvent.click(screen.getByRole('tab', { name: /activity/i }))
    expect(screen.queryByRole('button', { name: 'Full view' })).not.toBeInTheDocument()
  })
})

describe('a member who holds a set of roles', () => {
  type Held = { roles?: string[]; role?: string }
  const original = { ...MEMBERS[0] } as Record<string, unknown>
  const holding = (held: Held) => {
    delete (MEMBERS[0] as Record<string, unknown>).roles
    Object.assign(MEMBERS[0], { role: 'REVIEWER' }, held)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    resetFixtures()
    failMembers = false
    failReviews = false
    holdSecondary = false
    getUrls.length = 0
    DOCS = []
  })
  afterEach(() => {
    for (const k of Object.keys(MEMBERS[0])) delete (MEMBERS[0] as Record<string, unknown>)[k]
    Object.assign(MEMBERS[0], original)
  })

  it('{Editor, Reviewer} gets both the edit controls and the review actions', async () => {
    holding({ role: 'CREATOR', roles: ['CREATOR', 'REVIEWER'] })
    await renderView()
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Request changes' })).toBeInTheDocument()
    expect(screen.getByTestId('document-upload-input')).toBeInTheDocument()
  })

  it('{Editor} edits but gets no review actions, even when assigned', async () => {
    holding({ role: 'CREATOR', roles: ['CREATOR'] })
    await renderView()
    expect(await screen.findByTestId('document-upload-input')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Request changes' })).not.toBeInTheDocument()
  })

  it('{} is a read-only Viewer: no edit controls and no review actions', async () => {
    holding({ role: 'REVIEWER', roles: [] })
    await renderView()
    await new Promise((r) => setTimeout(r, 50)) // let the role read settle
    expect(screen.queryByTestId('document-upload-input')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  })

  it('a server that sends only the legacy role still gates correctly', async () => {
    holding({ role: 'CREATOR' })
    await renderView()
    expect(await screen.findByTestId('document-upload-input')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument()
  })

  it('only offers members who can review in the reviewer picker', async () => {
    // user-2 holds Editor + Reviewer; user-3 is a plain Editor now.
    Object.assign(MEMBERS[1], { roles: ['CREATOR', 'REVIEWER'] })
    Object.assign(MEMBERS[2], { roles: ['CREATOR'] })
    try {
      REVIEWERS = []
      await renderView()
      const panel = within(screen.getByTestId('properties-panel'))
      await userEvent.click(panel.getByRole('button', { name: /add reviewer/i }))
      expect(await screen.findByText('Cara Creator')).toBeInTheDocument()
      expect(screen.queryByText('Rita Reviewer')).not.toBeInTheDocument()
    } finally {
      delete (MEMBERS[1] as Record<string, unknown>).roles
      delete (MEMBERS[2] as Record<string, unknown>).roles
    }
  })
})

describe('a Workflow that needs a reviewer other than the author', () => {
  const independent: WorkflowView = {
    ...VIEW,
    transitions: [{ ...VIEW.transitions[0], requireIndependentReviewer: true }],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    resetFixtures()
    failMembers = false
    failReviews = false
    holdSecondary = false
    getUrls.length = 0
    DOCS = []
    viewOverride = independent
  })

  it('withholds Approve from the author, says why, and keeps Request changes', async () => {
    ISSUE = { ...ISSUE, createdBy: 'user-1' } // user-1 is the signed-in, assigned reviewer
    await renderView()
    const approve = await screen.findByRole('button', { name: 'Approve' })
    expect(approve).toBeDisabled()
    expect(screen.getByText('This Workflow needs a reviewer other than the author')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Request changes' })).toBeEnabled()
  })

  it('leaves Approve alone for a reviewer who is not the author', async () => {
    await renderView() // createdBy is user-2
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeEnabled()
    expect(screen.queryByText('This Workflow needs a reviewer other than the author')).not.toBeInTheDocument()
  })

  it('does not offer the author in the reviewer picker', async () => {
    Object.assign(MEMBERS[1], { roles: ['CREATOR', 'REVIEWER'] }) // Cara, the author
    ISSUE = { ...ISSUE, createdBy: 'user-2' }
    REVIEWERS = []
    try {
      await renderView()
      await userEvent.click(within(screen.getByTestId('properties-panel')).getByRole('button', { name: /add reviewer/i }))
      expect(await screen.findByText('Rita Reviewer')).toBeInTheDocument()
      expect(screen.queryByText('Cara Creator')).not.toBeInTheDocument()
    } finally {
      delete (MEMBERS[1] as Record<string, unknown>).roles
    }
  })
})

describe('tab links: the open tab is in the address bar', () => {
  const TWO_DOCS: MockDoc[] = [
    { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'line one\nline two' },
    { id: 'doc-2', filename: 'design.md', contentType: 'text/markdown', content: 'design content here' },
  ]
  const arriveAt = (search: string) =>
    window.history.replaceState(null, '', `/app/projects/proj-1/engineering/issues/COND-42${search}`)
  const params = () => new URLSearchParams(window.location.search)

  beforeEach(() => {
    vi.clearAllMocks()
    resetFixtures()
    failMembers = false
    failReviews = false
    holdSecondary = false
    getUrls.length = 0
    DOCS = TWO_DOCS.map((d) => ({ ...d }))
  })
  afterEach(() => vi.restoreAllMocks())

  it('names the default document once it opens (B1)', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    await waitFor(() => expect(window.location.search).toBe('?doc=prd.md'))
  })

  it('follows tab clicks, replacing the URL rather than pushing history (B2–B4)', async () => {
    const push = vi.spyOn(window.history, 'pushState')
    await renderView()
    await screen.findByText('line one', { exact: false })

    await userEvent.click(screen.getByRole('tab', { name: /design\.md/ }))
    await waitFor(() => expect(window.location.search).toBe('?doc=design.md'))

    await userEvent.click(screen.getByRole('tab', { name: /activity/i }))
    await waitFor(() => expect(window.location.search).toBe('?tab=activity'))

    await userEvent.click(screen.getByRole('tab', { name: /^plan$/i }))
    await waitFor(() => expect(window.location.search).toBe('?tab=plan'))

    await userEvent.click(screen.getByRole('tab', { name: /^prd\.md/ }))
    await waitFor(() => expect(window.location.search).toBe('?doc=prd.md'))

    expect(push).not.toHaveBeenCalled()
  })

  it('opens the document a ?doc=<filename> link names (B5)', async () => {
    arriveAt('?doc=design.md')
    await renderView()
    expect(await screen.findByText('design content here')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /design\.md/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByText('line one', { exact: false })).not.toBeInTheDocument()
    expect(window.location.search).toBe('?doc=design.md')
  })

  it('opens a ?doc=<id> link (an older notification link) and rewrites it to the filename (B6)', async () => {
    arriveAt('?doc=doc-2')
    await renderView()
    expect(await screen.findByText('design content here')).toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toBe('?doc=design.md'))
  })

  it('falls back to the PRD for a document that is not there, quietly (B7)', async () => {
    arriveAt('?doc=missing.md')
    await renderView()
    expect(await screen.findByText('line one', { exact: false })).toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toBe('?doc=prd.md'))
    expect(toastErrorSpy).not.toHaveBeenCalled()
  })

  it('does not open a binary document from a link, which would pop a window (B8)', async () => {
    DOCS = [...DOCS, { id: 'doc-3', filename: 'spec.pdf', contentType: 'application/pdf' }]
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    arriveAt('?doc=spec.pdf')
    await renderView()
    expect(await screen.findByText('line one', { exact: false })).toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toBe('?doc=prd.md'))
    expect(open).not.toHaveBeenCalled()
  })

  it('opens the Activity tab from ?tab=activity (B9)', async () => {
    arriveAt('?tab=activity')
    await renderView()
    await waitFor(() => expect(screen.getByRole('tab', { name: /activity/i })).toHaveAttribute('aria-selected', 'true'))
    expect(screen.queryByText('line one', { exact: false })).not.toBeInTheDocument()
    expect(window.location.search).toBe('?tab=activity')
  })

  it('opens the Plan tab from ?tab=plan when the item has a plan', async () => {
    arriveAt('?tab=plan')
    await renderView()
    await waitFor(() => expect(screen.getByRole('tab', { name: /^plan$/i })).toHaveAttribute('aria-selected', 'true'))
    expect(window.location.search).toBe('?tab=plan')
  })

  it('ignores ?tab=plan on an item without a plan and opens the default document (B10)', async () => {
    ISSUE = { ...ISSUE, type: 'TASK', childCount: 0 }
    arriveAt('?tab=plan')
    await renderView()
    expect(screen.queryByRole('tab', { name: /^plan$/i })).not.toBeInTheDocument()
    expect(await screen.findByText('line one', { exact: false })).toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toBe('?doc=prd.md'))
  })

  it('leaves an unresolved ?doc= alone while the documents load (B11)', async () => {
    holdSecondary = true
    arriveAt('?doc=design.md')
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    await screen.findByText('My PRD')
    await new Promise((r) => setTimeout(r, 20))
    expect(window.location.search).toBe('?doc=design.md')
  })

  it('keeps unrelated parameters while switching tabs (B12)', async () => {
    arriveAt('?doc=design.md&utm_source=slack')
    await renderView()
    await screen.findByText('design content here')
    await userEvent.click(screen.getByRole('tab', { name: /activity/i }))
    await waitFor(() => expect(params().get('tab')).toBe('activity'))
    expect(params().get('utm_source')).toBe('slack')
    expect(params().has('doc')).toBe(false)
  })

  it('leaves the URL alone on the Details tab (B13)', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    await waitFor(() => expect(window.location.search).toBe('?doc=prd.md'))
    await userEvent.click(screen.getByRole('tab', { name: 'Details' }))
    expect(window.location.search).toBe('?doc=prd.md')
  })

  it('keeps the document in the URL through full view (B14)', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    await userEvent.click(screen.getByRole('button', { name: 'Full view' }))
    expect(screen.getByRole('dialog', { name: 'prd.md, full view' })).toBeInTheDocument()
    expect(window.location.search).toBe('?doc=prd.md')
    await userEvent.keyboard('{Escape}')
    expect(window.location.search).toBe('?doc=prd.md')
  })

  it('names a newly uploaded document (B15)', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    fireEvent.change(await screen.findByTestId('document-upload-input'), {
      target: { files: [new File(['# notes'], 'notes.md')] },
    })
    expect(await screen.findByRole('tab', { name: 'notes.md' })).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(window.location.search).toBe('?doc=notes.md'))
  })

  it('names the selected document on Details, not a tab left over from before', async () => {
    await renderView()
    await screen.findByText('line one', { exact: false })
    await userEvent.click(screen.getByRole('tab', { name: /design\.md/ }))
    await userEvent.click(screen.getByRole('tab', { name: /activity/i }))
    await waitFor(() => expect(window.location.search).toBe('?tab=activity'))
    await userEvent.click(screen.getByRole('tab', { name: 'Details' }))
    await waitFor(() => expect(window.location.search).toBe('?doc=design.md'))
  })

  it('clears ?tab= when an item with no documents goes back to its Content tab', async () => {
    DOCS = []
    ISSUE = { ...ISSUE, type: 'TASK', childCount: 0 }
    await renderView()
    await userEvent.click(await screen.findByRole('tab', { name: /activity/i }))
    await waitFor(() => expect(window.location.search).toBe('?tab=activity'))
    await userEvent.click(screen.getByRole('tab', { name: 'PRD' }))
    await waitFor(() => expect(window.location.search).toBe(''))
  })

  it('writes nothing for an item with no documents (B16)', async () => {
    DOCS = []
    ISSUE = { ...ISSUE, type: 'TASK', childCount: 0 }
    await renderView()
    await screen.findByRole('tab', { name: 'PRD' })
    expect(window.location.search).toBe('')
  })

  it('opens the document from a comment notification and leaves the filename in the URL (C3)', async () => {
    COMMENTS = [{
      id: 'c1', documentId: 'doc-2', authorId: 'user-2', authorName: 'Cara Creator', content: 'look here',
      lineNumber: 1, createdAt: '2026-07-02T00:00:00Z', replies: [],
    }]
    arriveAt('?comment=c1&doc=doc-2')
    await renderView()
    expect(await screen.findByText('design content here')).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: /design\.md/ })).toHaveAttribute('aria-selected', 'true')
    await waitFor(() => expect(params().get('doc')).toBe('design.md'))
  })

  it('opens the document a comment is on when the link has no ?doc= (C4)', async () => {
    COMMENTS = [{
      id: 'c1', documentId: 'doc-2', authorId: 'user-2', authorName: 'Cara Creator', content: 'look here',
      lineNumber: 1, createdAt: '2026-07-02T00:00:00Z', replies: [],
    }]
    arriveAt('?comment=c1')
    await renderView()
    expect(await screen.findByText('design content here')).toBeInTheDocument()
    await waitFor(() => expect(params().get('doc')).toBe('design.md'))
  })
})
