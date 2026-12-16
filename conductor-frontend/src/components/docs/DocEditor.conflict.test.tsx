import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="md">{content}</div>,
}))
vi.mock('@/components/ui/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen: false, setFullscreen: vi.fn() }),
}))
import { DocEditor } from './DocEditor'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const doc = { content: 'version four', hash: 'hash-4' }
const newer = { content: 'version five', hash: 'hash-5' }
const save = vi.fn()
const loadLatest = vi.fn()
const conflict = Object.assign(new Error('changed'), { status: 409, detail: 'changed' })

function setup() {
  const onSaved = vi.fn()
  render(<DocEditor
      initialContent={doc.content}
      initialHash={doc.hash}
      title="Runbook"
      canEdit
      save={save}
      loadLatest={loadLatest}
      onSaved={onSaved}
      onCancel={vi.fn()}
    />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mine' } })
  return { onSaved }
}

describe('DocEditor save conflict (AC-P0-3.1, AC-P0-3.2)', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.resetAllMocks()
  })

  it('saves naming the hash it loaded', async () => {
    vi.mocked(save).mockResolvedValue(doc)
    const { onSaved } = setup()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(save).toHaveBeenCalledWith('mine', 'hash-4')
  })

  it('a refused save shows the changed prompt with Reload and Replace with mine, and does not close the editor', async () => {
    vi.mocked(save).mockRejectedValue(conflict)
    const { onSaved } = setup()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('This doc changed since you opened it')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Replace with mine' })).toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('Reload loads the newer version into the editor and the next save names its hash', async () => {
    vi.mocked(save).mockRejectedValueOnce(conflict).mockResolvedValueOnce(newer)
    vi.mocked(loadLatest).mockResolvedValue(newer)
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reload' }))

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('version five'))
    expect(screen.queryByText('This doc changed since you opened it')).not.toBeInTheDocument()

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'version five, edited' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2))
    expect(save).toHaveBeenLastCalledWith('version five, edited', 'hash-5')
  })

  it('Replace with mine saves my text over the newer hash', async () => {
    vi.mocked(save).mockRejectedValueOnce(conflict).mockResolvedValueOnce(doc)
    vi.mocked(loadLatest).mockResolvedValue(newer)
    const { onSaved } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Replace with mine' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(save).toHaveBeenLastCalledWith('mine', 'hash-5')
  })
})
