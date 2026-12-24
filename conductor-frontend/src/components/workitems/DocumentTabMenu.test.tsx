import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('@/lib/useBreakpoint', () => ({
  useIsDesktop: () => true,
  useBreakpoint: () => ({ isDesktop: true, isMobile: false }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'user-1' } }),
}))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))
vi.mock('@/components/layout/CommandPalette', () => ({ registerPaletteActions: () => () => {} }))
vi.mock('@/lib/workflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workflows')>()
  const view = () => ({
    slug: 'ENGINEERING', noun: 'PRD', area: 'ENGINEERING', defaultView: 'list', version: 1,
    types: ['PRD'], statuses: [], transitions: [], assetTypes: [],
  })
  return { ...actual, useWorkflowView: () => view(), useWorkflowViewSettled: () => ({ view: view(), settled: true }) }
})

const ISSUE = { id: 'wi-1', title: 'My PRD', type: 'PRD', status: 'DRAFT', displayId: 'COND-42', createdBy: 'user-2',
  createdAt: '2026-07-01T00:00:00Z', updatedAt: '2026-07-10T00:00:00Z', workflow: 'ENGINEERING' }

const api = vi.hoisted(() => ({
  docs: [] as Array<Record<string, unknown>>,
  post: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    if (url.includes('/versions/')) {
      return Promise.resolve({ version: { number: 3, author: { label: 'Claude' }, source: 'agent', createdAt: '2026-12-01T10:00:00Z' }, content: 'THE BODY' })
    }
    if (url.includes('/versions')) {
      return Promise.resolve({ versions: [3, 2, 1].map((number) => (
        { number, author: { label: 'Claude' }, source: 'agent', createdAt: `2026-12-01T1${number}:00:00Z` })) })
    }
    const one = url.match(/\/documents\/([^/]+)$/)
    if (one) return Promise.resolve(api.docs.find((d) => d.id === one[1]))
    if (url.includes('/documents')) return Promise.resolve(api.docs.map((d) => ({ ...d, content: undefined })))
    if (url.includes('/members')) {
      return Promise.resolve([{ userId: 'user-1', role: 'ADMIN', roles: ['ADMIN'], name: 'Ada', email: 'a@x.com' }])
    }
    return Promise.resolve([])
  },
  apiPost: (...args: unknown[]) => api.post(...args), apiPatch: vi.fn(), apiDelete: vi.fn(), apiPut: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))
vi.mock('@/components/workitems/WorkItemDocumentEditor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/workitems/WorkItemDocumentEditor')>()
  return {
    ...actual,
    WorkItemDocumentEditor: ({ filename, contentType, initialContent }: { filename: string; contentType: string; initialContent: string }) => (
      <div data-testid="editor" data-content-type={contentType} data-initial-content={initialContent}>editing {filename}</div>
    ),
  }
})

import { WorkItemDetailView } from './WorkItemDetailView'
import { invalidateMembersCache } from '@/lib/workflows'

async function openRename(filename = 'prd.md') {
  const user = userEvent.setup()
  render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
  const trigger = await screen.findByRole('button', { name: `Actions for ${filename}` })
  await act(async () => { await new Promise((r) => setTimeout(r, 100)) })
  await user.click(trigger)
  await user.click(await screen.findByRole('menuitem', { name: /Rename/ }))
  return { user, input: await screen.findByLabelText('Filename') }
}

beforeEach(() => {
  api.docs = [
    { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'THE BODY' },
    { id: 'doc-2', filename: 'other.md', contentType: 'text/markdown', content: 'OTHER' },
  ]
  api.post.mockReset()
  api.post.mockImplementation(async (url: string, body: { filename: string }) => {
    const id = url.match(/\/documents\/([^/]+)\/rename$/)![1]
    api.docs = api.docs.map((d) => (d.id === id ? { ...d, filename: body.filename } : d))
    return {}
  })
  localStorage.clear()
  window.history.replaceState(null, '', '/')
  invalidateMembersCache('proj-1')
})

describe('DocumentTabMenu rename', () => {
  it('TP-36 renames prd.md: the tab shows the new name, ?doc= follows it and History still opens', async () => {
    const { user, input } = await openRename()
    await user.clear(input)
    await user.type(input, 'spec.md')
    await user.click(screen.getByRole('button', { name: 'Rename' }))

    expect(await screen.findByRole('tab', { name: /spec\.md/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: /prd\.md/ })).not.toBeInTheDocument()
    expect(api.post).toHaveBeenCalledTimes(1)
    const [url, body, , headers] = api.post.mock.calls[0]
    expect(url).toBe('/api/v2/projects/proj-1/work-items/wi-1/documents/doc-1/rename')
    expect(body).toEqual({ filename: 'spec.md' })
    expect(headers).toEqual({ 'X-Conductor-Client': 'web' })
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('doc')).toBe('spec.md'))

    await user.click(screen.getByRole('button', { name: 'History' }))
    const panel = await screen.findByRole('region', { name: 'Document history' })
    expect(await within(panel).findByRole('button', { name: /v3(?!\d)/ })).toBeInTheDocument()
    expect(within(panel).getByRole('button', { name: /v1(?!\d)/ })).toBeInTheDocument()
  })

  it('TP-36 a name already on the Work Item shows "That name is taken" and sends nothing', async () => {
    const { user, input } = await openRename()
    await user.clear(input)
    await user.type(input, 'other.md')
    await user.click(screen.getByRole('button', { name: 'Rename' }))
    expect(await screen.findByText('That name is taken')).toBeInTheDocument()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('TP-36 a server 409 is shown as "That name is taken" and the tab keeps its name', async () => {
    api.post.mockRejectedValueOnce(Object.assign(new Error('taken'), { status: 409 }))
    const { user, input } = await openRename()
    await user.clear(input)
    await user.type(input, 'late.md')
    await user.click(screen.getByRole('button', { name: 'Rename' }))
    expect(await screen.findByText('That name is taken')).toBeInTheDocument()
    // The page behind an open modal is hidden from assistive technology now that the dialog opens after the menu closed.
    expect(screen.getByRole('tab', { name: /prd\.md/, hidden: true })).toBeInTheDocument()
  })

  it('refuses a name that breaks the rule and sends nothing', async () => {
    const { user, input } = await openRename()
    await user.clear(input)
    await user.type(input, 'notes.txt')
    await user.click(screen.getByRole('button', { name: 'Rename' }))
    expect(await screen.findByText('Keep the .md extension.')).toHaveAttribute('role', 'alert')
    expect(api.post).not.toHaveBeenCalled()
  })

  it('leaves the name alone and sends nothing when it is unchanged', async () => {
    const { user } = await openRename()
    await user.click(screen.getByRole('button', { name: 'Rename' }))
    await waitFor(() => expect(screen.queryByLabelText('Filename')).not.toBeInTheDocument())
    expect(api.post).not.toHaveBeenCalled()
  })

  it('each tab has its own menu trigger, named for it', async () => {
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    expect(await screen.findByRole('button', { name: 'Actions for prd.md' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actions for other.md' })).toBeInTheDocument()
  })
})
