import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { WorkflowView } from '@/types/workItem'
import {
  usePublishReadiness,
  PublishReadinessAction,
  type PublishPreflight,
  type UsePublishReadinessArgs,
  FindingMessage,
  needsConsentLink,
} from './publishReadiness'

const { toastErrorSpy } = vi.hoisted(() => ({ toastErrorSpy: vi.fn() }))
vi.mock('@/components/ui/toast', async () => {
  const actual = await vi.importActual<typeof import('@/components/ui/toast')>('@/components/ui/toast')
  return { ...actual, toastError: toastErrorSpy }
})

const API = 'https://api.test'
const PROJECT = 'project-1'
const WORK_ITEM = 'post-1'

const VIEW: WorkflowView = {
  slug: 'MARKETING',
  noun: 'Post',
  area: 'MARKETING',
  defaultView: 'calendar',
  version: 1,
  types: ['POST'],
  statuses: [
    { id: 'DRAFT', label: 'Draft', category: 'open' },
    { id: 'IN_REVIEW', label: 'In Review', category: 'in_progress' },
    { id: 'SCHEDULED', label: 'Scheduled', category: 'in_progress' },
  ],
  transitions: [],
  assetTypes: ['instagram_post'],
}

function preflight(overrides: Partial<PublishPreflight> = {}): PublishPreflight {
  return {
    publishing: true,
    ready: true,
    blockers: [],
    warnings: [],
    nextTransition: { to: 'IN_REVIEW', label: 'Submit for review', requiresReview: false },
    consent: { required: false, verdict: 'NOT_REQUIRED' },
    review: { gated: true, assignedReviewers: 0, satisfied: false, reviewerRole: 'REVIEWER' },
    earliestFireTime: '2026-09-04T12:10:00Z',
    ...overrides,
  }
}

let current: PublishPreflight = preflight()
let patches: Array<Record<string, unknown>> = []
let patchRejection: { status: number; detail: string } | null = null

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method ?? 'GET'
  if (method === 'GET' && url.endsWith('/publish-preflight')) {
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => current }
  }
  if (method === 'PATCH') {
    patches.push(JSON.parse(String(init?.body ?? '{}')))
    if (patchRejection) {
      return { ok: false, status: patchRejection.status, headers: { get: () => 'application/json' }, json: async () => ({ detail: patchRejection!.detail }) }
    }
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) }
  }
  throw new Error(`unexpected ${method} ${url}`)
})

beforeEach(() => {
  current = preflight()
  patches = []
  patchRejection = null
  toastErrorSpy.mockClear()
  fetchMock.mockClear()
  vi.stubEnv('NEXT_PUBLIC_API_URL', API)
  vi.stubGlobal('fetch', fetchMock)
})

/** Mirrors how WorkItemDetailView wires the hook: one call, fed to both the header action and the card. */
function Harness(props: Partial<UsePublishReadinessArgs> = {}) {
  const state = usePublishReadiness({
    projectId: PROJECT,
    workItemId: WORK_ITEM,
    token: 't',
    status: 'DRAFT',
    canEdit: true,
    workflowView: VIEW,
    ...props,
  })
  return <PublishReadinessAction state={state} />
}

function renderCard(props: Partial<UsePublishReadinessArgs> = {}) {
  const onStatusChanged = vi.fn()
  render(<Harness onStatusChanged={onStatusChanged} {...props} />)
  return { onStatusChanged }
}

describe('usePublishReadiness + PublishReadinessAction', () => {
  it('counts the blockers and offers the next move disabled with the first as its reason', async () => {
    current = preflight({
      ready: false,
      blockers: [
        { code: 'NO_MEDIA', message: 'no uploaded media file is attached — upload at least one image or video' },
        { code: 'NO_TARGETS', message: 'no publish target is selected — pick at least one account to publish to' },
      ],
      warnings: [{ code: 'MEDIA_ADVISORY', message: 'YouTube will treat this as a Short', targetId: 't-1' }],
    })
    renderCard()

    expect(await screen.findByText(/2 things to fix/)).toBeInTheDocument()
    // On a phone the sentence takes its own line and the button wraps below it instead of overflowing.
    const bar = screen.getByTestId('readiness-action')
    expect(bar).toHaveClass('flex-wrap', 'min-w-0', 'max-w-full')
    expect(screen.getByText(/2 things to fix/)).toHaveClass('max-sm:basis-full')
    const button = screen.getByRole('button', { name: 'Submit for review' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', expect.stringContaining('no uploaded media file'))
  })

  it('says the author\'s own approval does not count when the gate requires an independent reviewer', async () => {
    current = preflight({
      nextTransition: { to: 'APPROVED', label: 'Approve', requiresReview: true },
      review: { gated: true, assignedReviewers: 1, satisfied: false, requireIndependentReviewer: true },
    })
    renderCard()
    expect(await screen.findByText(/author's own approval doesn't count/)).toBeInTheDocument()
  })

  it('counts a finding once when the server repeats it per file', async () => {
    const dup = { code: 'MEDIA_SIZE', message: 'This image is too small' }
    current = preflight({ ready: false, blockers: [dup, { ...dup }, { ...dup }, { code: 'NO_TARGETS', message: 'pick an account' }, { ...dup }] })
    renderCard()
    expect(await screen.findByText(/2 things to fix/)).toBeInTheDocument()
  })

  it('takes the next move when ready, reports the new status, and re-asks the server', async () => {
    const { onStatusChanged } = renderCard()
    const button = await screen.findByRole('button', { name: 'Submit for review' })
    expect(button).toBeEnabled()
    expect(screen.getByText(/Assign a reviewer/)).toBeInTheDocument()

    current = preflight({ nextTransition: { to: 'APPROVED', label: 'Approve', requiresReview: true }, review: { gated: true, assignedReviewers: 1, satisfied: false } })
    await userEvent.click(button)

    await waitFor(() => expect(patches).toEqual([{ status: 'IN_REVIEW' }]))
    expect(onStatusChanged).toHaveBeenCalledWith('IN_REVIEW')
    // A review-gated next move is the reviewer's verdict, not a button here.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument())
    expect(screen.getByText(/Waiting on 1 reviewer/)).toBeInTheDocument()
  })

  it('asks who should review before submitting into a review-gated status, and assigns them first', async () => {
    const gated: WorkflowView = {
      ...VIEW,
      transitions: [{ from: 'IN_REVIEW', to: 'APPROVED', label: 'Approve', requiresReview: true, reviewOutcomes: ['approve', 'request_changes'] }],
    }
    const onAssignReviewer = vi.fn(async () => {})
    const onUnassignReviewer = vi.fn(async () => {})
    const { onStatusChanged } = renderCard({
      workflowView: gated,
      reviewers: [{ userId: 'u-old', name: 'Olga Old' }],
      eligibleReviewers: [{ userId: 'u-rev', name: 'Rita Reviewer', email: 'rita@x.test' }],
      onAssignReviewer,
      onUnassignReviewer,
    })
    await userEvent.click(await screen.findByRole('button', { name: 'Submit for review' }))

    // Nothing moved yet: the dialog is up, with the current reviewer already ticked.
    expect(patches).toEqual([])
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('Who should review it?')
    expect(screen.getByRole('checkbox', { name: /Olga Old/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Rita Reviewer/ })).not.toBeChecked()

    await userEvent.click(screen.getByRole('checkbox', { name: /Olga Old/ }))
    // With nobody picked the submit is withheld and says why.
    expect(screen.getByRole('button', { name: 'Submit for review' })).toBeDisabled()
    expect(dialog).toHaveTextContent('Pick at least one reviewer.')

    await userEvent.click(screen.getByRole('checkbox', { name: /Rita Reviewer/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Submit for review' }))

    await waitFor(() => expect(patches).toEqual([{ status: 'IN_REVIEW' }]))
    expect(onAssignReviewer).toHaveBeenCalledWith('u-rev')
    expect(onUnassignReviewer).toHaveBeenCalledWith('u-old')
    expect(onStatusChanged).toHaveBeenCalledWith('IN_REVIEW')
  })

  it('moves at once when the next status has no review gate, even with reviewers to offer', async () => {
    const ungated: WorkflowView = { ...VIEW, transitions: [{ from: 'IN_REVIEW', to: 'SCHEDULED', label: 'Schedule' }] }
    renderCard({ workflowView: ungated, reviewers: [], eligibleReviewers: [{ userId: 'u-rev', name: 'Rita Reviewer' }] })
    await userEvent.click(await screen.findByRole('button', { name: 'Submit for review' }))

    await waitFor(() => expect(patches).toEqual([{ status: 'IN_REVIEW' }]))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('surfaces a refused move as a toast and stays on the server’s answer', async () => {
    patchRejection = { status: 422, detail: 'Cannot move Post to IN_REVIEW: the fire time is less than 10 minutes in the future' }
    renderCard()
    await userEvent.click(await screen.findByRole('button', { name: 'Submit for review' }))

    await waitFor(() => expect(toastErrorSpy).toHaveBeenCalled())
    expect(String(toastErrorSpy.mock.calls[0]![0])).toContain('less than 10 minutes')
  })

  it('renders nothing for a Work Item whose Workflow does not publish, and no button for a reviewer', async () => {
    current = preflight({ publishing: false, nextTransition: null })
    const { container } = render(<Harness />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(container.textContent).toBe('')

    current = preflight()
    renderCard({ canEdit: false })
    await screen.findByText(/Everything checks out/)
    expect(screen.queryByRole('button', { name: 'Submit for review' })).not.toBeInTheDocument()
  })

  it('never asks the server when the page already knows the Workflow does not publish', async () => {
    const { container } = render(<Harness enabled={false} />)
    await new Promise((r) => setTimeout(r, 0))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(container.textContent).toBe('')
  })

  it('hands every answer to the page, so the status menu can refuse the same move', async () => {
    current = preflight({ ready: false, blockers: [{ code: 'FIRE_TIME_TOO_SOON', message: 'the fire time is too soon' }] })
    const onPreflight = vi.fn()
    renderCard({ onPreflight })
    await waitFor(() => expect(onPreflight).toHaveBeenCalled())
    expect(onPreflight).toHaveBeenCalledWith(expect.objectContaining({ ready: false, nextTransition: expect.objectContaining({ to: 'IN_REVIEW' }) }))
  })

  it('speaks to the reviewer when asked to: silent while the gate is met, the blocker count otherwise', async () => {
    function ReviewerHarness() {
      const state = usePublishReadiness({ projectId: PROJECT, workItemId: WORK_ITEM, token: 't', status: 'IN_REVIEW', canEdit: true, workflowView: VIEW })
      return <PublishReadinessAction state={state} forReviewer />
    }
    current = preflight({ nextTransition: { to: 'APPROVED', label: 'Approve', requiresReview: true } })
    const { unmount } = render(<ReviewerHarness />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(screen.queryByText(/Waiting on|Everything checks out/)).not.toBeInTheDocument()
    unmount()

    current = preflight({ ready: false, nextTransition: { to: 'APPROVED', label: 'Approve', requiresReview: true }, blockers: [{ code: 'NO_MEDIA', message: 'This post has no uploaded media.' }] })
    render(<ReviewerHarness />)
    expect(await screen.findByText('1 thing to fix before it can be approved. Send it back to the author.')).toBeInTheDocument()
  })

  it('shows nothing in the header once there is no next move; the status chip already says where it is', async () => {
    current = preflight({ nextTransition: null })
    renderCard({ status: 'SCHEDULED' })
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(screen.queryByText(/nothing left to check/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Submit|Resubmit|Schedule/ })).not.toBeInTheDocument()
  })

  it('re-asks the server when refreshKey changes', async () => {
    const { rerender } = render(<Harness refreshKey={1} />)
    await screen.findByText(/Everything checks out/)
    const before = fetchMock.mock.calls.length
    current = preflight({ ready: false, blockers: [{ code: 'NO_MEDIA', message: 'no uploaded media file is attached' }] })
    rerender(<Harness refreshKey={2} />)
    await screen.findByText(/1 thing to fix/)
    expect(fetchMock.mock.calls.length).toBeGreaterThan(before)
  })
})

describe('FindingMessage', () => {
  const finding = (code: string) => ({ code, message: 'Choose who can see this post on the TikTok consent page', targetId: 't1' })

  it('shows the server message as written, with a consent-page link for a consent code', async () => {
    window.history.pushState({}, '', '/app/projects/p9/marketing/posts/x')
    render(<p><FindingMessage finding={finding('CONSENT_NEVER_GIVEN')} /></p>)
    expect(screen.getByText(/Choose who can see this post on the TikTok consent page/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open the TikTok consent page' })).toHaveAttribute(
      'href',
      '/app/projects/p9/marketing/consent'
    )
  })

  it('links by code only: consent codes, or PUBLISH_OPTIONS on a TikTok target', () => {
    expect(needsConsentLink(finding('CONSENT_NEVER_GIVEN'), false)).toBe(true)
    expect(needsConsentLink(finding('CONSENT_SUPERSEDED'), false)).toBe(true)
    expect(needsConsentLink(finding('PUBLISH_OPTIONS'), true)).toBe(true)
    expect(needsConsentLink(finding('PUBLISH_OPTIONS'), false)).toBe(false)
    expect(needsConsentLink(finding('NO_MEDIA'), true)).toBe(false)
  })

  it('does not link a message that merely mentions the consent page', () => {
    window.history.pushState({}, '', '/app/projects/p9/marketing/posts/x')
    render(<p><FindingMessage finding={finding('NO_MEDIA')} /></p>)
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })
})

describe('sandbox TikTok schedule notice', () => {
  function renderWith(sandboxTikTok: boolean) {
    function H() {
      const state = usePublishReadiness({
        projectId: PROJECT,
        workItemId: WORK_ITEM,
        token: 't',
        status: 'DRAFT',
        canEdit: true,
        workflowView: VIEW,
      })
      return <PublishReadinessAction state={state} sandboxTikTok={sandboxTikTok} />
    }
    render(<H />)
  }

  it('says sandbox posts are visible only to sandbox target users, without disabling the move', async () => {
    renderWith(true)
    expect(await screen.findByTestId('sandbox-notice')).toHaveTextContent(/only the sandbox.s target users can see them/)
    expect(screen.getByRole('button', { name: 'Submit for review' })).toBeEnabled()
  })

  it('shows no notice for Production destinations', async () => {
    renderWith(false)
    await screen.findByRole('button', { name: 'Submit for review' })
    expect(screen.queryByTestId('sandbox-notice')).not.toBeInTheDocument()
  })
})
