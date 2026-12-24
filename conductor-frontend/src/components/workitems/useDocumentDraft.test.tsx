import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen: false, setFullscreen: vi.fn() }),
}))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))
const apiPut = vi.fn()
vi.mock('@/lib/api', () => ({
  apiGet: vi.fn(),
  apiPut: (...a: unknown[]) => apiPut(...a),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDocumentEditor } from './WorkItemDocumentEditor'
import { ToastProvider } from '@/components/ui/toast'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const KEY = 'doc_draft_user-1_doc-1'
const DAY = 24 * 60 * 60 * 1000

function seed(over: Partial<{ text: string; baseHash: string; savedAt: number }> = {}) {
  localStorage.setItem(KEY, JSON.stringify({ version: 1, text: 'typed before the tab closed', baseHash: 'hash-1', savedAt: Date.now() - 60_000, ...over }))
}

function mount(initialHash = 'hash-1') {
  const onSaved = vi.fn()
  const onCancel = vi.fn()
  const utils = render(
    <ToastProvider>
      <WorkItemDocumentEditor
        projectId="proj-1" workItemId="wi-1" documentId="doc-1" userId="user-1" filename="notes.md" token="t"
        initialContent="original" initialHash={initialHash} onSaved={onSaved} onCancel={onCancel}
      />
    </ToastProvider>
  )
  return { onSaved, onCancel, ...utils }
}

describe('document draft kept in the browser', () => {
  beforeEach(() => {
    localStorage.clear()
    apiPut.mockReset()
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('TP-17: typing is kept, and reopening offers Restore, which fills the editor', async () => {
    const first = mount()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'unsaved words' } })
    act(() => { vi.advanceTimersByTime(1000) })
    expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ text: 'unsaved words', baseHash: 'hash-1' })
    first.unmount()

    mount()
    expect(screen.getByRole('status')).toHaveTextContent(/Restore unsaved changes from .+\?/)
    expect(screen.queryByText(/document changed since this draft/)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(screen.getByRole('textbox')).toHaveValue('unsaved words')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('TP-18: a draft with a stale base hash says so, and Save sends the draft hash so the conflict dialog opens', async () => {
    seed({ baseHash: 'hash-OLD' })
    apiPut.mockRejectedValueOnce(Object.assign(new Error('changed'), { status: 409, extensions: { currentContentHash: 'hash-1' } }))
    const { onSaved } = mount('hash-1')
    expect(screen.getByRole('status')).toHaveTextContent('The document changed since this draft; saving will ask you to choose.')
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(apiPut.mock.calls[0][1]).toMatchObject({ content: 'typed before the tab closed', baseContentHash: 'hash-OLD' })
    expect(await screen.findByText('This doc changed since you opened it')).toBeInTheDocument()
    expect(apiPut).toHaveBeenCalledTimes(1)
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('typing while the offer is open keeps the offered draft; Restore waits, and Discard keeps the typed text', async () => {
    seed()
    mount()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'typed over the offer' } })
    act(() => { vi.advanceTimersByTime(2000) })
    expect(JSON.parse(localStorage.getItem(KEY)!).text).toBe('typed before the tab closed')
    expect(screen.getByRole('button', { name: 'Restore' })).toBeDisabled()
    expect(screen.getByRole('textbox')).toHaveValue('typed over the offer')

    await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(screen.getByRole('textbox')).toHaveValue('typed over the offer')
  })

  it('a draft dated far in the future is ignored', () => {
    seed({ savedAt: 1e308 })
    mount()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('TP-20: Discard removes the draft', async () => {
    seed()
    mount()
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByRole('textbox')).toHaveValue('original')
  })

  it('TP-20: a successful save removes the draft', async () => {
    apiPut.mockResolvedValueOnce({ contentHash: 'hash-2' })
    const { onSaved, unmount } = mount()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited' } })
    act(() => { vi.advanceTimersByTime(1000) })
    expect(localStorage.getItem(KEY)).not.toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalled())
    unmount()
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('TP-20: a draft older than 7 days is not offered and is dropped', () => {
    seed({ savedAt: Date.now() - 8 * DAY })
    mount()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('a draft of another user or document is not offered', () => {
    localStorage.setItem('doc_draft_user-2_doc-1', JSON.stringify({ version: 1, text: 'x', baseHash: 'hash-1', savedAt: Date.now() }))
    mount()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('TP-65: when storage throws, editing and saving still work and no draft is offered', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('full', 'QuotaExceededError') })
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('denied') })
    apiPut.mockResolvedValueOnce({ contentHash: 'hash-2' })
    const { onSaved } = mount()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'edited' } })
    act(() => { vi.advanceTimersByTime(1000) })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => expect(onSaved).toHaveBeenCalledWith({ content: 'edited', hash: 'hash-2' }))
  })

  it('Discard on the offer stores the text typed over it without another keystroke', async () => {
    seed()
    mount()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'several paragraphs' } })
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
    act(() => { vi.advanceTimersByTime(1000) })
    expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ text: 'several paragraphs', baseHash: 'hash-1' })
  })

  it('a save that finishes after the editor closed drops the draft only when it is the saved text', async () => {
    for (const [stored, left] of [['typed', null], ['newer text', 'newer text']] as const) {
      let answer!: (v: unknown) => void
      apiPut.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
      const view = mount()
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'typed' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      view.unmount()
      seed({ text: stored })
      await act(async () => { answer({ contentHash: 'h2' }) })
      const raw = localStorage.getItem(KEY)
      expect(raw ? JSON.parse(raw).text : null).toBe(left)
      localStorage.clear()
    }
  })

  it('a save leaves an older draft nobody answered on offer', async () => {
    seed()
    apiPut.mockResolvedValue({ contentHash: 'h2' })
    const { onSaved } = mount()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new text' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(JSON.parse(localStorage.getItem(KEY)!).text).toBe('typed before the tab closed')
  })

  it('restoring a draft the document already says removes it, so it is not offered again', async () => {
    seed({ text: 'original' })
    mount()
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})
