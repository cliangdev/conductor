import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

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
  const view = { slug: 'ENGINEERING', noun: 'PRD', area: 'ENGINEERING', defaultView: 'list', version: 1, types: ['PRD'], statuses: [], transitions: [] }
  return { ...actual, useWorkflowView: () => view, useWorkflowViewSettled: () => ({ view, settled: true }) }
})

const ISSUE = { id: 'wi-1', title: 'My PRD', type: 'PRD', status: 'DRAFT', displayId: 'COND-42', createdBy: 'user-1',
  createdAt: '2026-07-01T00:00:00Z', updatedAt: '2026-07-10T00:00:00Z', workflow: 'ENGINEERING' }
let DOCS: unknown[]
const getUrls: string[] = []

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    getUrls.push(url)
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    if (url.includes('/versions/')) {
      const n = Number(url.split('?')[0].split('/').pop())
      return Promise.resolve({
        version: { number: n, author: { label: 'Claude' }, source: 'agent', createdAt: '2026-12-01T10:00:00Z' },
        content: n === 1 ? 'OLD CONTENT' : 'CURRENT CONTENT',
      })
    }
    if (url.includes('/versions')) {
      return Promise.resolve({ versions: [
        { number: 2, author: { label: 'Bryan', userId: 'user-1' }, source: 'web', createdAt: '2026-12-01T11:00:00Z' },
        { number: 1, author: { label: 'Claude' }, source: 'agent', createdAt: '2026-12-01T10:00:00Z' },
      ] })
    }
    if (url.includes('/documents')) return Promise.resolve(DOCS)
    if (url.includes('/members')) return Promise.resolve([{ userId: 'user-1', role: 'ADMIN', name: 'Ada', email: 'a@x.com' }])
    return Promise.resolve([])
  },
  apiPost: vi.fn(), apiPatch: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDetailView } from './WorkItemDetailView'

describe('WorkItemDetailView History', () => {
  afterEach(() => window.history.replaceState(null, '', '/'))
  beforeEach(() => {
    getUrls.length = 0
    DOCS = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'CURRENT CONTENT' }]
  })

  it('puts a History button beside the full-view toggle on a markdown document', async () => {
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    const history = await screen.findByRole('button', { name: 'History' })
    const full = screen.getByRole('button', { name: 'Full view' })
    expect(history.parentElement).toBe(full.parentElement)
  })

  it('puts a History button beside the full-view toggle on an HTML document', async () => {
    DOCS = [{ id: 'doc-2', filename: 'prd.html', contentType: 'text/html', content: '<html><body>hi</body></html>' }]
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    const history = await screen.findByRole('button', { name: 'History' })
    expect(history.parentElement).toBe(screen.getByRole('button', { name: 'Full view' }).parentElement)
  })

  it('opens history mode on the current version, hiding the tabs and the properties panel', async () => {
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    expect(await screen.findByRole('tab', { name: /prd\.md/ })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'History' }))
    await screen.findByRole('region', { name: 'Document history' })

    expect(await screen.findByTestId('markdown')).toHaveTextContent('CURRENT CONTENT')
    expect(screen.getByText('Current version')).toBeInTheDocument()
    expect(screen.queryByText(/not current/)).not.toBeInTheDocument()
    expect(screen.queryByRole('tablist', { name: 'Work item content' })).not.toBeInTheDocument()
    expect(document.getElementById('wi-tabpanel-details')!.className.split(' ')).toContain('hidden')
    expect(screen.getByRole('complementary', { name: 'Version history' })).toBeInTheDocument()
  })

  it('views version 1 from its row, and the arrow brings the document back', async () => {
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    await userEvent.click(await screen.findByRole('button', { name: 'History' }))
    const panel = await screen.findByRole('complementary', { name: 'Version history' })
    await userEvent.click(await within(panel).findByRole('button', { name: /v1(?!\d)/ }))

    await waitFor(() => expect(screen.getByTestId('markdown')).toHaveTextContent('OLD CONTENT'))
    expect(getUrls.some((u) => u.endsWith('/documents/prd.md/versions/1?documentId=doc-1'))).toBe(true)

    await userEvent.click(screen.getByRole('button', { name: 'Exit history' }))
    await waitFor(() => expect(screen.getByText('CURRENT CONTENT', { exact: false })).toBeInTheDocument())
    expect(screen.getByRole('tab', { name: /prd\.md/ })).toBeInTheDocument()
  })

  it('moves focus into history mode, and Escape leaves it with focus back on History', async () => {
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    const button = await screen.findByRole('button', { name: 'History' })
    await userEvent.click(button)
    const region = await screen.findByRole('region', { name: 'Document history' })
    expect(region).toHaveFocus()

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Document history' })).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('button', { name: 'History' })).toHaveFocus())
    expect(screen.getByRole('button', { name: 'History' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('opens from full view, shows history in it, and leaving history returns to full view', async () => {
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Full view' }))
    const full = await screen.findByRole('dialog', { name: /full view/ })
    await userEvent.click(within(full).getByRole('button', { name: 'History' }))

    // Still the full-view dialog, now holding history mode.
    expect(await within(screen.getByRole('dialog', { name: /full view/ })).findByRole('region', { name: 'Document history' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Exit history' }))
    const back = await screen.findByRole('dialog', { name: /full view/ })
    expect(within(back).queryByRole('region', { name: 'Document history' })).not.toBeInTheDocument()
    expect(within(back).getByRole('button', { name: 'History' })).toBeInTheDocument()
  })

  it('Escape in history inside full view leaves history first, and the next Escape leaves full view', async () => {
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Full view' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: /full view/ })).getByRole('button', { name: 'History' }))
    await screen.findByRole('region', { name: 'Document history' })

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Document history' })).not.toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: /full view/ })).toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /full view/ })).not.toBeInTheDocument())
  })

  it('toggles from the button: History opens it again after it was left', async () => {
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    await userEvent.click(await screen.findByRole('button', { name: 'History' }))
    await screen.findByRole('region', { name: 'Document history' })
    await userEvent.click(screen.getByRole('button', { name: 'Exit history' }))
    await userEvent.click(await screen.findByRole('button', { name: 'History' }))
    expect(await screen.findByRole('region', { name: 'Document history' })).toBeInTheDocument()
  })

  it('names the document in the top bar, and the switcher moves history to another document without closing it', async () => {
    DOCS = [
      { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'CURRENT CONTENT' },
      { id: 'doc-2', filename: 'test-plan.md', contentType: 'text/markdown', content: 'PLAN CONTENT' },
    ]
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    await userEvent.click(await screen.findByRole('button', { name: 'History' }))
    const region = await screen.findByRole('region', { name: 'Document history' })
    expect(within(region).getByRole('heading', { level: 2 })).toHaveTextContent('prd.md')
    expect(within(region).getByText('PRD')).toBeInTheDocument()

    await userEvent.click(within(region).getByRole('button', { name: /switch document/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /test-plan\.md/ }))

    await waitFor(() => expect(screen.getByRole('region', { name: 'Document history' })).toBeInTheDocument())
    const next = screen.getByRole('region', { name: 'Document history' })
    await waitFor(() => expect(within(next).getByRole('heading', { level: 2 })).toHaveTextContent('test-plan.md'))
    expect(within(next).getByText('Test plan')).toBeInTheDocument()
    expect(getUrls.some((u) => u.includes('/documents/test-plan.md/versions'))).toBe(true)
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('doc')).toBe('test-plan.md'))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('version')).toBe('2'))
  })

  it('the switcher lists only documents that have content, so it never lands on an empty one', async () => {
    DOCS = [
      { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'CURRENT CONTENT' },
      { id: 'doc-2', filename: 'empty.md', contentType: 'text/markdown', content: '' },
      { id: 'doc-3', filename: 'critique.md', contentType: 'text/markdown', content: 'CRITIQUE' },
    ]
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    await userEvent.click(await screen.findByRole('button', { name: 'History' }))
    await userEvent.click(await screen.findByRole('button', { name: /switch document/ }))
    expect(await screen.findByRole('menuitem', { name: /critique\.md/ })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /empty\.md/ })).not.toBeInTheDocument()
  })
})
