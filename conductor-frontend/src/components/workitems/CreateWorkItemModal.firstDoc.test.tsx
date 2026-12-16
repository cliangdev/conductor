import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { WorkflowView } from '@/types/workItem'
import { CreateWorkItemModal } from './CreateWorkItemModal'

const { pushSpy, toastErrorSpy, isDesktop } = vi.hoisted(() => ({
  pushSpy: vi.fn(),
  toastErrorSpy: vi.fn(),
  isDesktop: { value: true },
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: pushSpy }) }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => isDesktop.value }))
vi.mock('@/components/ui/toast', async () => {
  const actual = await vi.importActual<typeof import('@/components/ui/toast')>('@/components/ui/toast')
  return { ...actual, toastError: toastErrorSpy }
})

const API = 'https://api.test'
let calls: { method: string; url: string; body: unknown; headers: Record<string, string> }[] = []
let putStatus = 200

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const method = init?.method ?? 'GET'
  calls.push({ method, url, body: JSON.parse(String(init?.body ?? 'null')), headers: (init?.headers ?? {}) as Record<string, string> })
  const json = { 'content-type': 'application/json' }
  if (method === 'POST')
    return { ok: true, status: 201, headers: { get: () => json['content-type'] }, json: async () => ({ id: 'wi-9', displayId: 'COND-9' }) }
  if (method === 'PUT') {
    const ok = putStatus < 400
    return { ok, status: putStatus, headers: { get: () => json['content-type'] }, json: async () => (ok ? {} : { detail: 'boom' }) }
  }
  throw new Error(`unexpected ${method} ${url}`)
})

const ENGINEERING: WorkflowView = {
  slug: 'ENGINEERING', noun: 'Issue', area: 'ENGINEERING', defaultView: 'list', version: 1,
  types: ['PRD', 'BUG'], statuses: [], transitions: [],
}
const MARKETING: WorkflowView = { ...ENGINEERING, slug: 'MARKETING', noun: 'Post', area: 'MARKETING', types: ['POST'], assetTypes: ['facebook_post'] }

beforeEach(() => {
  calls = []
  putStatus = 200
  isDesktop.value = true
  pushSpy.mockClear()
  toastErrorSpy.mockClear()
  fetchMock.mockClear()
  vi.stubEnv('NEXT_PUBLIC_API_URL', API)
  vi.stubGlobal('fetch', fetchMock)
})

function renderModal(view: WorkflowView = ENGINEERING) {
  render(
    <CreateWorkItemModal
      open
      onOpenChange={vi.fn()}
      projectId="proj-1"
      workflowSlug={view.slug}
      workflowView={view}
      detailArea="engineering"
      noun={view.noun}
      token="tok"
      onCreated={vi.fn()}
    />
  )
}

async function fillAndSubmit(doc: string) {
  await userEvent.type(screen.getByLabelText(/^Title/), 'Autumn plan')
  if (doc) await userEvent.type(screen.getByLabelText(/^First document/), doc)
  await userEvent.click(screen.getByRole('button', { name: /Create issue/i }))
}

describe('CreateWorkItemModal first document', () => {
  it('TP-26 creates the item, then the blank document, and opens it in the editor', async () => {
    renderModal()
    await fillAndSubmit('prd.md')

    await waitFor(() => expect(pushSpy).toHaveBeenCalled())
    expect(calls.map((c) => c.method)).toEqual(['POST', 'PUT'])
    expect(calls[1].url).toBe(`${API}/api/v2/projects/proj-1/work-items/wi-9/documents/prd.md`)
    expect(calls[1].body).toEqual({ content: '', contentType: 'text/markdown' })
    expect(calls[1].headers).toMatchObject({ 'X-Conductor-Client': 'web' })
    expect(pushSpy).toHaveBeenCalledWith('/app/projects/proj-1/engineering/issues/COND-9?doc=prd.md&edit=1')
    expect(toastErrorSpy).not.toHaveBeenCalled()
  })

  it('TP-27 still opens the item, with a toast, when the document cannot be created', async () => {
    putStatus = 500
    renderModal()
    await fillAndSubmit('prd.md')

    await waitFor(() => expect(pushSpy).toHaveBeenCalled())
    expect(pushSpy).toHaveBeenCalledWith('/app/projects/proj-1/engineering/issues/COND-9')
    expect(toastErrorSpy).toHaveBeenCalledTimes(1)
    expect(toastErrorSpy.mock.calls[0][0]).toMatch(/prd\.md was not/)
  })

  it('without a filename it creates only the item and opens it plainly', async () => {
    renderModal()
    await fillAndSubmit('')
    await waitFor(() => expect(pushSpy).toHaveBeenCalled())
    expect(calls.map((c) => c.method)).toEqual(['POST'])
    expect(pushSpy).toHaveBeenCalledWith('/app/projects/proj-1/engineering/issues/COND-9')
  })

  it('refuses a name the document rule rejects, before anything is created', async () => {
    renderModal()
    await fillAndSubmit('notes.txt')
    expect(await screen.findByRole('alert')).toHaveTextContent(/\.md or \.html/)
    expect(calls).toHaveLength(0)
    expect(pushSpy).not.toHaveBeenCalled()
  })

  it('states that the field is optional in text', () => {
    renderModal()
    expect(screen.getByLabelText(/^First document/)).toBeInTheDocument()
    expect(screen.getByText(/^First document/)).toHaveTextContent('First document (optional)')
  })

  it('has no field on a publishing Workflow', () => {
    renderModal(MARKETING)
    expect(screen.queryByLabelText(/^First document/)).not.toBeInTheDocument()
  })

  it('has no field on a phone, where the editor does not open', () => {
    isDesktop.value = false
    renderModal()
    expect(screen.queryByLabelText(/^First document/)).not.toBeInTheDocument()
  })
})
