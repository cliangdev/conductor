import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen: false, setFullscreen: vi.fn() }),
}))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))
vi.mock('@/lib/api', () => ({
  apiGet: vi.fn(), apiPut: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDocumentEditor } from './WorkItemDocumentEditor'
import { ToastProvider } from '@/components/ui/toast'
import { allowDocumentDrafts } from './useDocumentDraft'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const KEY = 'doc_draft_user-1_doc-1'

function setup() {
  const onCancel = vi.fn()
  render(
    <ToastProvider>
      <WorkItemDocumentEditor
        projectId="proj-1" workItemId="wi-1" documentId="doc-1" userId="user-1" filename="notes.md" token="t"
        initialContent="original" initialHash="hash-1" onSaved={vi.fn()} onCancel={onCancel}
      />
    </ToastProvider>
  )
  return { onCancel }
}

describe('Work Item document editor: Cancel and an offered draft (TP-174)', () => {
  beforeEach(() => {
    allowDocumentDrafts()
    localStorage.clear()
    localStorage.setItem(KEY, JSON.stringify({ version: 1, text: 'draft text', baseHash: 'hash-1', savedAt: Date.now() - 60_000 }))
  })

  it('Cancel without typing leaves the offered draft stored', async () => {
    const { onCancel } = setup()
    expect(await screen.findByText(/Restore unsaved changes from/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalled()
    expect(localStorage.getItem(KEY)).not.toBeNull()
  })

  it('Discard on the offer removes the draft', async () => {
    setup()
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }))
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('Cancel after typing over the offer (the caller has confirmed) removes the draft', async () => {
    const { onCancel } = setup()
    await screen.findByText(/Restore unsaved changes from/)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'typed over' } })
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).not.toHaveBeenCalled()
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard' }))
    expect(onCancel).toHaveBeenCalled()
    expect(localStorage.getItem(KEY)).toBeNull()
  })
})
