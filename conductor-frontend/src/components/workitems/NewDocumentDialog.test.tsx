import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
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
  put: vi.fn(),
}))

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    const one = url.match(/\/documents\/([^/]+)$/)
    if (one) return Promise.resolve(api.docs.find((d) => d.id === one[1]))
    if (url.includes('/documents')) return Promise.resolve(api.docs.map((d) => ({ ...d, content: undefined })))
    if (url.includes('/members')) {
      return Promise.resolve([{ userId: 'user-1', role: 'ADMIN', roles: ['ADMIN'], name: 'Ada', email: 'a@x.com' }])
    }
    return Promise.resolve([])
  },
  apiPost: vi.fn(), apiPatch: vi.fn(), apiDelete: vi.fn(),
  apiPut: (...args: unknown[]) => api.put(...args),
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

async function openDialog() {
  const user = userEvent.setup()
  render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
  const button = await screen.findByRole('button', { name: 'New document' })
  await act(async () => { await new Promise((r) => setTimeout(r, 100)) })
  await user.click(button)
  return { user, input: await screen.findByLabelText('Filename') }
}

beforeEach(() => {
  api.docs = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'THE BODY' }]
  api.put.mockReset()
  api.put.mockImplementation(async (url: string, body: { content: string; contentType: string }) => {
    const filename = decodeURIComponent(url.split('/documents/')[1])
    api.docs.push({ id: 'doc-new', filename, contentType: body.contentType, content: body.content })
    return {}
  })
  localStorage.clear()
  invalidateMembersCache('proj-1')
})

describe('NewDocumentDialog', () => {
  it('TP-21 creates notes.md and opens it in the editor', async () => {
    const { user, input } = await openDialog()
    await user.type(input, 'notes.md')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(screen.getByTestId('editor')).toHaveTextContent('editing notes.md'))
    expect(api.put).toHaveBeenCalledTimes(1)
    const [url, body, , headers] = api.put.mock.calls[0]
    expect(url).toContain('/documents/notes.md')
    expect(body).toEqual({ content: '', contentType: 'text/markdown' })
    expect(headers).toEqual({ 'X-Conductor-Client': 'web' })
    expect(screen.getByRole('tab', { name: /notes\.md/ })).toBeInTheDocument()
  })

  it('TP-21 a new .html starts with the minimal HTML shell', async () => {
    const { user, input } = await openDialog()
    await user.type(input, 'page.html')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(api.put).toHaveBeenCalled())
    const body = api.put.mock.calls[0][1] as { content: string; contentType: string }
    expect(body.contentType).toBe('text/html')
    expect(body.content).toContain('<!DOCTYPE html>')
    expect(body.content).toContain('<meta charset="utf-8">')
    expect(body.content).toMatch(/<meta name="viewport"/)
    expect(body.content).toContain('<title>page</title>')
    expect(body.content).toMatch(/<body>\s*<\/body>/)
  })

  it('COND-182 creating page.html opens the HTML source editor with the shell content', async () => {
    const { user, input } = await openDialog()
    await user.type(input, 'page.html')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    const editor = await screen.findByTestId('editor')
    expect(editor).toHaveTextContent('editing page.html')
    expect(editor).toHaveAttribute('data-content-type', 'text/html')
    const shell = editor.getAttribute('data-initial-content')!
    expect(shell).toContain('<!DOCTYPE html>')
    expect(shell).toContain('<title>page</title>')
  })

  it('TP-22 a name already on the Work Item shows "That name is taken" and sends nothing', async () => {
    const { user, input } = await openDialog()
    await user.type(input, 'prd.md')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    expect(await screen.findByText('That name is taken')).toBeInTheDocument()
    expect(api.put).not.toHaveBeenCalled()
  })

  it.each([409, 428])('TP-22 a server %i is shown as "That name is taken"', async (status) => {
    api.put.mockRejectedValueOnce(Object.assign(new Error('exists'), { status }))
    const { user, input } = await openDialog()
    await user.type(input, 'late.md')
    await user.click(screen.getByRole('button', { name: 'Create' }))
    expect(await screen.findByText('That name is taken')).toBeInTheDocument()
    expect(screen.queryByTestId('editor')).not.toBeInTheDocument()
  })

  it('TP-180: the hint under the field is plain words, and the detail waits for the error', async () => {
    await openDialog()
    expect(screen.getByText("Use a name ending in .md or .html. It can't contain / or \\.")).toBeInTheDocument()
    expect(screen.queryByText(/bytes|control characters/)).not.toBeInTheDocument()
  })

  it.each(['notes.txt', '../x.md', 'a/b.md', 'a\\b.md', '.md', 'x'.repeat(253) + '.md', ''])(
    'TP-23 refuses %j with the allowed-names text and sends nothing',
    async (name) => {
      const { user, input } = await openDialog()
      if (name) await user.type(input, name)
      await user.click(screen.getByRole('button', { name: 'Create' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('ending in .md or .html')
      expect(input).toHaveAttribute('aria-describedby', screen.getByRole('alert').id)
      expect(api.put).not.toHaveBeenCalled()
    }
  )
})
