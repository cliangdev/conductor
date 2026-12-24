import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen: false, setFullscreen: vi.fn() }),
}))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))
const apiPut = vi.fn()
const apiGet = vi.fn()
vi.mock('@/lib/api', () => ({
  apiGet: (...a: unknown[]) => apiGet(...a),
  apiPut: (...a: unknown[]) => apiPut(...a),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDocumentEditor } from './WorkItemDocumentEditor'
import { ToastProvider } from '@/components/ui/toast'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const PATH = '/api/v2/projects/proj-1/work-items/wi-1/documents/notes.md'

function stale(hash?: string) {
  return Object.assign(new Error('changed'), { status: 409, extensions: hash ? { currentContentHash: hash } : {} })
}

function setup() {
  const onSaved = vi.fn()
  const onCancel = vi.fn()
  render(
    <ToastProvider>
      <WorkItemDocumentEditor
        projectId="proj-1" workItemId="wi-1" documentId="doc-1" filename="notes.md" token="t"
        initialContent="mine to start" initialHash="hash-1" onSaved={onSaved} onCancel={onCancel}
      />
    </ToastProvider>
  )
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'my edit' } })
  return { onSaved, onCancel }
}

describe('Work Item document editor: save conflicts', () => {
  beforeEach(() => {
    apiPut.mockReset()
    apiGet.mockReset()
  })

  it('a 409 with a current hash saves nothing and offers Reload or Replace with mine', async () => {
    apiPut.mockRejectedValueOnce(stale('hash-9'))
    const { onSaved } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('This doc changed since you opened it')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Replace with mine' })).toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()
    expect(apiPut).toHaveBeenCalledTimes(1)
  })

  it('Replace with mine resends my text with the 409\'s currentContentHash', async () => {
    apiPut.mockRejectedValueOnce(stale('hash-9')).mockResolvedValueOnce({ contentHash: 'hash-10' })
    const { onSaved } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Replace with mine' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ content: 'my edit', hash: 'hash-10' }))
    expect(apiPut).toHaveBeenLastCalledWith(
      PATH,
      { content: 'my edit', contentType: 'text/markdown', baseContentHash: 'hash-9', documentId: 'doc-1' },
      't',
      { 'X-Conductor-Client': 'web' }
    )
    expect(apiGet).not.toHaveBeenCalled()
  })

  it('Reload drops my edits and shows the latest', async () => {
    apiPut.mockRejectedValueOnce(stale('hash-9'))
    apiGet.mockResolvedValue({ content: 'agent version', contentHash: 'hash-9' })
    setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Reload' }))

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('agent version'))
    expect(apiPut).toHaveBeenCalledTimes(1)
  })

  it('Escape closes the conflict dialog and keeps my edits', async () => {
    apiPut.mockRejectedValueOnce(stale('hash-9'))
    setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('This doc changed since you opened it')
    await userEvent.keyboard('{Escape}')

    await waitFor(() => expect(screen.queryByText('This doc changed since you opened it')).not.toBeInTheDocument())
    expect(screen.getByRole('textbox')).toHaveValue('my edit')
  })

  it('a 409 with no current hash opens the deleted dialog and saves nothing', async () => {
    apiPut.mockRejectedValueOnce(stale())
    const { onSaved } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('This document was deleted')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save as a new document' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument()
    expect(screen.queryByText('This doc changed since you opened it')).not.toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('Save as a new document creates it with my text and no base hash', async () => {
    apiPut.mockRejectedValueOnce(stale()).mockResolvedValueOnce({ contentHash: 'fresh-1' })
    const { onSaved } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Save as a new document' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ content: 'my edit', hash: 'fresh-1' }))
    const body = apiPut.mock.calls[1][1]
    expect(body).toEqual({ content: 'my edit', contentType: 'text/markdown' })
    expect(body).not.toHaveProperty('baseContentHash')
  })

  it('a refused Save as a new document keeps my text in the editor', async () => {
    apiPut.mockRejectedValueOnce(stale()).mockRejectedValueOnce(Object.assign(new Error('taken'), { status: 428 }))
    const { onSaved, onCancel } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Save as a new document' }))

    await waitFor(() => expect(screen.queryByText('This document was deleted')).not.toBeInTheDocument())
    expect(screen.getByRole('textbox')).toHaveValue('my edit')
    expect(onSaved).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('Discard closes the editor', async () => {
    apiPut.mockRejectedValueOnce(stale())
    const { onCancel } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    expect(onCancel).toHaveBeenCalled()
  })

  it('Escape closes the deleted dialog and keeps my edits', async () => {
    apiPut.mockRejectedValueOnce(stale())
    const { onCancel } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('This document was deleted')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByText('This document was deleted')).not.toBeInTheDocument())
    expect(screen.getByRole('textbox')).toHaveValue('my edit')
    expect(onCancel).not.toHaveBeenCalled()
  })
})
