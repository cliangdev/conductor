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
vi.mock('@monaco-editor/react', () => ({
  default: (props: { value: string; onChange: (v: string) => void; options?: { ariaLabel?: string } }) => (
    <textarea data-testid="monaco" aria-label={props.options?.ariaLabel} value={props.value}
      onChange={(e) => props.onChange(e.target.value)} />
  ),
}))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
const apiPut = vi.fn()
const apiGet = vi.fn()
vi.mock('@/lib/api', () => ({
  apiGet: (...a: unknown[]) => apiGet(...a),
  apiPut: (...a: unknown[]) => apiPut(...a),
  apiErrorMessage: (e: unknown, fallback: string) => (e as { detail?: string })?.detail ?? fallback,
}))

import { WorkItemDocumentEditor } from './WorkItemDocumentEditor'
import { ToastProvider } from '@/components/ui/toast'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const BASE = '/api/v2/projects/proj-1/work-items/wi-1/documents/'

function renamed(current: string) {
  return Object.assign(new Error('renamed'), { status: 409, extensions: { currentFilename: current } })
}
function changed(hash: string) {
  return Object.assign(new Error('changed'), { status: 409, extensions: { currentContentHash: hash } })
}

function gone() {
  return Object.assign(new Error('gone'), { status: 409, extensions: {} })
}

async function setup(filename = 'notes.md', contentType = 'text/markdown') {
  const onSaved = vi.fn()
  render(
    <ToastProvider>
      <WorkItemDocumentEditor
        projectId="proj-1" workItemId="wi-1" documentId="doc-1" filename={filename} contentType={contentType} token="t"
        initialContent="mine to start" initialHash="hash-1" onSaved={onSaved} onCancel={vi.fn()}
      />
    </ToastProvider>
  )
  const box = contentType === 'text/html' ? await screen.findByTestId('monaco') : screen.getAllByRole('textbox')[0]
  fireEvent.change(box, { target: { value: 'my edit' } })
  return { onSaved }
}

const puts = () => apiPut.mock.calls.map((c) => ({ path: c[0] as string, body: c[1] as Record<string, unknown> }))

describe('Work Item document editor: the document was renamed while it was open (TP-39)', () => {
  beforeEach(() => {
    apiPut.mockReset()
    apiGet.mockReset()
  })

  it('a 409 naming a new filename retries once on that name with the same base hash, and creates nothing at the old one', async () => {
    apiPut.mockRejectedValueOnce(renamed('log.md')).mockResolvedValueOnce({ contentHash: 'hash-2' })
    const { onSaved } = await setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ content: 'my edit', hash: 'hash-2' }))
    expect(puts().map((p) => p.path)).toEqual([BASE + 'notes.md', BASE + 'log.md'])
    expect(puts()[1].body.baseContentHash).toBe('hash-1')
    expect(puts()[0].body.baseContentHash).toBe('hash-1')
    expect(await screen.findByText(/notes\.md was renamed to log\.md/)).toBeInTheDocument()
  })

  it('works for an HTML document edited in the source editor, keeping its content type', async () => {
    apiPut.mockRejectedValueOnce(renamed('page.html')).mockResolvedValueOnce({ contentHash: 'hash-2' })
    const { onSaved } = await setup('old.html', 'text/html')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(puts()[1].path).toBe(BASE + 'page.html')
    expect(puts()[1].body.contentType).toBe('text/html')
  })

  it('a normal conflict on the retry opens the conflict dialog, and Replace with mine writes to the new name', async () => {
    apiPut.mockRejectedValueOnce(renamed('log.md')).mockRejectedValueOnce(changed('hash-9'))
      .mockResolvedValueOnce({ contentHash: 'hash-10' })
    const { onSaved } = await setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Replace with mine' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ content: 'my edit', hash: 'hash-10' }))
    expect(puts().map((p) => p.path)).toEqual([BASE + 'notes.md', BASE + 'log.md', BASE + 'log.md'])
    expect(puts()[2].body.baseContentHash).toBe('hash-9')
  })

  it('another rename on the retry does not loop: the text stays and the error names the current filename', async () => {
    apiPut.mockRejectedValueOnce(renamed('log.md')).mockRejectedValueOnce(renamed('final.md'))
    const { onSaved } = await setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText(/final\.md/)).toBeInTheDocument()
    expect(apiPut).toHaveBeenCalledTimes(2)
    expect(onSaved).not.toHaveBeenCalled()
    expect(screen.getAllByRole('textbox')[0]).toHaveValue('my edit')
    expect(screen.queryByText('This document was deleted')).not.toBeInTheDocument()
  })

  it('any other failure of the retry keeps what was typed', async () => {
    apiPut.mockRejectedValueOnce(renamed('log.md')).mockRejectedValueOnce(Object.assign(new Error('x'), { status: 500, detail: 'Server broke' }))
    const { onSaved } = await setup()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Server broke')).toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()
    expect(screen.getAllByRole('textbox')[0]).toHaveValue('my edit')
  })

  // COND-193 fix round 1: the editor knows which document it opened, and says so on every write to it.
  describe('a save names the document it means (TP-167)', () => {
    it('sends the document id on the first try, the retry and "Replace with mine", for the markdown editor', async () => {
      apiPut.mockRejectedValueOnce(renamed('x.md')).mockRejectedValueOnce(changed('hash-9')).mockResolvedValueOnce({ contentHash: 'hash-10' })
      const { onSaved } = await setup()
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))
      await userEvent.click(await screen.findByRole('button', { name: 'Replace with mine' }))

      await waitFor(() => expect(onSaved).toHaveBeenCalled())
      expect(puts().map((p) => p.body.documentId)).toEqual(['doc-1', 'doc-1', 'doc-1'])
    })

    it('does the same for the HTML source editor', async () => {
      apiPut.mockRejectedValueOnce(renamed('x.html')).mockResolvedValueOnce({ contentHash: 'hash-2' })
      const { onSaved } = await setup('old.html', 'text/html')
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() => expect(onSaved).toHaveBeenCalled())
      expect(puts().map((p) => p.body.documentId)).toEqual(['doc-1', 'doc-1'])
      expect(puts()[1].path).toBe(BASE + 'x.html')
    })

    it('case A and B: a 409 naming this document\'s own new name is followed, and the text lands there', async () => {
      // The server answers from the id, so another document holding or having held "notes.md" cannot be named instead.
      apiPut.mockRejectedValueOnce(renamed('log.md')).mockResolvedValueOnce({ contentHash: 'hash-2' })
      const { onSaved } = await setup()
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ content: 'my edit', hash: 'hash-2' }))
      expect(puts().map((p) => p.path)).toEqual([BASE + 'notes.md', BASE + 'log.md'])
      expect(apiGet).not.toHaveBeenCalled()
    })

    it('"Save as a new document" creates without a document id', async () => {
      apiPut.mockRejectedValueOnce(gone()).mockResolvedValueOnce({ contentHash: 'hash-3' })
      await setup()
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))
      await userEvent.click(await screen.findByRole('button', { name: 'Save as a new document' }))

      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(2))
      expect(puts()[1].body).not.toHaveProperty('documentId')
      expect(puts()[1].body).not.toHaveProperty('baseContentHash')
    })

    it('forgets a followed rename when the document\'s filename prop changes', async () => {
      apiPut.mockRejectedValueOnce(renamed('log.md')).mockRejectedValueOnce(Object.assign(new Error('x'), { status: 500, detail: 'Server broke' })) // the name followed is kept
      const view = render(
        <ToastProvider>
          <WorkItemDocumentEditor projectId="proj-1" workItemId="wi-1" documentId="doc-1" filename="notes.md" token="t"
            initialContent="mine to start" initialHash="hash-1" onSaved={vi.fn()} onCancel={vi.fn()} />
        </ToastProvider>
      )
      fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'my edit' } })
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))
      await screen.findByText('Server broke')

      apiPut.mockResolvedValueOnce({ contentHash: 'hash-5' })
      view.rerender(
        <ToastProvider>
          <WorkItemDocumentEditor projectId="proj-1" workItemId="wi-1" documentId="doc-1" filename="final.md" token="t"
            initialContent="mine to start" initialHash="hash-1" onSaved={vi.fn()} onCancel={vi.fn()} />
        </ToastProvider>
      )
      fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'again' } })
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(3))
      expect(puts()[2].path).toBe(BASE + 'final.md')
    })
  })
})
