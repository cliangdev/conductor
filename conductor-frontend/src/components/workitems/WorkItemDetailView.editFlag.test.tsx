import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'


vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'user-1' } }),
}))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen: false, setFullscreen: vi.fn() }),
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
let DOC: { id: string; filename: string; contentType: string; content: string; contentHash: string }
const apiPut = vi.fn()

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    if (/\/documents\/doc-1$/.test(url)) return Promise.resolve(DOC)
    if (url.endsWith('/documents')) return Promise.resolve([{ ...DOC, content: undefined }])
    if (url.includes('/members')) return Promise.resolve([{ userId: 'user-1', role: 'ADMIN', name: 'Ada', email: 'a@x.com' }])
    return Promise.resolve([])
  },
  apiPost: vi.fn(), apiPatch: vi.fn(), apiDelete: vi.fn(),
  apiPut: (...args: unknown[]) => apiPut(...args),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDetailView } from './WorkItemDetailView'
import { ToastProvider } from '@/components/ui/toast'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

function open() {
  render(<ToastProvider><WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" /></ToastProvider>)
}

describe('open in the editor from ?edit=1', () => {
  beforeEach(() => {
    DOC = { id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: '', contentHash: '' }
  })
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('opens the named document in the editor, then removes the flag from the address', async () => {
    window.history.replaceState(null, '', '/x?doc=prd.md&edit=1')
    open()
    expect(await screen.findByRole('region', { name: 'Editing prd.md' })).toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toBe('?doc=prd.md'))
  })

  it('opens an HTML document in the HTML editor too', async () => {
    DOC = { id: 'doc-1', filename: 'page.html', contentType: 'text/html', content: '<p>Hi</p>', contentHash: 'h' }
    window.history.replaceState(null, '', '/x?doc=page.html&edit=1')
    open()
    expect(await screen.findByRole('region', { name: 'Editing page.html' })).toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toBe('?doc=page.html'))
  })

  it('does not open the editor without the flag', async () => {
    DOC.content = 'some text'
    window.history.replaceState(null, '', '/x?doc=prd.md')
    open()
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Editing prd.md' })).not.toBeInTheDocument()
  })
})
