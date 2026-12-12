import { describe, it, expect, vi, beforeEach } from 'vitest'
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
      return Promise.resolve({
        version: { number: 1, author: { label: 'Claude' }, source: 'agent', createdAt: '2026-12-01T10:00:00Z' },
        content: 'OLD CONTENT',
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

  it('opens the panel, views version 1 under the banner, and Back to current shows the document again', async () => {
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    await userEvent.click(await screen.findByRole('button', { name: 'History' }))
    const panel = await screen.findByRole('complementary', { name: 'Version history' })
    await userEvent.click(await within(panel).findByRole('button', { name: 'View version 1' }))

    expect(await screen.findByText('Viewing version 1, not current')).toBeInTheDocument()
    expect(screen.getByTestId('markdown')).toHaveTextContent('OLD CONTENT')
    expect(getUrls.some((u) => u.endsWith('/documents/prd.md/versions/1'))).toBe(true)

    await userEvent.click(screen.getByRole('button', { name: 'Back to current' }))
    await waitFor(() => expect(screen.getByText('CURRENT CONTENT', { exact: false })).toBeInTheDocument())
  })

  it('moves focus into the panel, toggles from the button, and Escape closes it with focus back on History', async () => {
    render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
    const button = await screen.findByRole('button', { name: 'History' })
    await userEvent.click(button)
    const panel = await screen.findByRole('complementary', { name: 'Version history' })
    expect(panel).toHaveFocus()
    expect(screen.getByRole('button', { name: 'History' })).toHaveAttribute('aria-expanded', 'true')

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Version history' })).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('button', { name: 'History' })).toHaveFocus())

    // The same button opens it again and, with the panel open, closes it.
    await userEvent.click(screen.getByRole('button', { name: 'History' }))
    await screen.findByRole('complementary', { name: 'Version history' })
    await userEvent.click(screen.getByRole('button', { name: 'History' }))
    await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Version history' })).not.toBeInTheDocument())
  })
})
