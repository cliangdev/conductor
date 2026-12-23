import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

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

const TOO_LARGE = 'Too large to edit here; upload a new file instead.'

function openEditor() {
  render(<ToastProvider><WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" /></ToastProvider>)
}

describe('WorkItemDocumentEditor', () => {
  beforeEach(() => {
    apiPut.mockReset()
    DOC = { id: 'doc-1', filename: 'test-plan.md', contentType: 'text/markdown', content: 'line one', contentHash: 'hash-1' }
  })
  afterEach(() => window.history.replaceState(null, '', '/'))

  it('saves the edited text with the opened hash and the web client header, then shows the saved text', async () => {
    apiPut.mockResolvedValue({ ...DOC, content: 'line one\nline two', contentHash: 'hash-2' })
    openEditor()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(within(screen.getByRole('region', { name: 'Editing test-plan.md' })).getByRole('textbox'), { target: { value: 'line one\nline two' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1))
    const [path, body, token, headers] = apiPut.mock.calls[0]
    expect(path).toBe('/api/v2/projects/proj-1/work-items/wi-1/documents/test-plan.md')
    expect(body).toEqual({ content: 'line one\nline two', contentType: 'text/markdown', baseContentHash: 'hash-1', documentId: 'doc-1' })
    expect(token).toBe('token')
    expect(headers).toEqual({ 'X-Conductor-Client': 'web' })
    // The editor closes and the saved document shows.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument())
    expect(await screen.findByText(/line two/)).toBeInTheDocument()
  })

  it('saving unchanged text closes the editor without an error', async () => {
    apiPut.mockResolvedValue({ ...DOC })
    openEditor()
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
  })

  it('a failed save keeps status and currentContentHash on the rejection', async () => {
    const conflict = Object.assign(new Error('changed'), { status: 409, extensions: { currentContentHash: 'hash-9' } })
    apiPut.mockRejectedValue(conflict)
    const { makeWorkItemSave } = await import('./WorkItemDocumentEditor')
    const save = makeWorkItemSave({ projectId: 'p', workItemId: 'w', filename: 'a.md', token: 't' })
    await expect(save('x', 'h')).rejects.toMatchObject({ status: 409, currentContentHash: 'hash-9' })
  })

  it('names the base hash even when the document has none, so the server decides', async () => {
    apiPut.mockResolvedValue({})
    const { makeWorkItemSave } = await import('./WorkItemDocumentEditor')
    await makeWorkItemSave({ projectId: 'p', workItemId: 'w', filename: 'a.md', token: 't' })('x', '')
    expect(apiPut.mock.calls[0][1]).toHaveProperty('baseContentHash', '')
  })

  it('a document of exactly 5,242,880 bytes can be edited', async () => {
    DOC.content = 'a'.repeat(5_242_880)
    openEditor()
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeEnabled()
    expect(screen.queryByText(TOO_LARGE)).not.toBeInTheDocument()
  })

  it('a document one byte over 5,242,880 has Edit disabled with the reason', async () => {
    DOC.content = 'a'.repeat(5_242_881)
    openEditor()
    const edit = await screen.findByRole('button', { name: 'Edit' })
    expect(edit).toBeDisabled()
    const reason = screen.getByText(TOO_LARGE)
    expect(reason).toBeInTheDocument()
    expect(reason.closest('.sr-only')).toBeNull()
    expect(edit).toHaveAccessibleDescription(TOO_LARGE)
  })

  it('counts UTF-8 bytes, not characters', async () => {
    DOC.content = 'é'.repeat(2_621_441) // 5,242,882 bytes, 2,621,441 characters
    openEditor()
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeDisabled()
  })
})
