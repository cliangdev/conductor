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

describe('DocEditor while a save runs (COND-167)', () => {
  beforeEach(() => { sessionStorage.clear(); vi.resetAllMocks() })

  it('the text cannot change until the save fails, and then it can again', async () => {
    let refuse!: (e: unknown) => void
    vi.mocked(save).mockImplementation(() => new Promise((_, reject) => { refuse = reject }))
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    const box = screen.getByRole('textbox')
    expect(box).toHaveAttribute('readonly')
    box.focus()
    fireEvent.keyDown(box, { key: 'b', metaKey: true })
    fireEvent.click(screen.getByTitle('Bullet list (⌘⇧8)'))
    expect(box).toHaveValue('mine')

    refuse(new Error('offline'))
    await waitFor(() => expect(box).not.toHaveAttribute('readonly'))
    expect(box).toHaveValue('mine')
  })

  it('stays read-only after a save that worked, until its owner closes it', async () => {
    vi.mocked(save).mockResolvedValue(doc)
    const { onSaved } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
  })

  it('Save waits for an image that is still uploading', async () => {
    let finish!: (v: { markdownSnippet: string }) => void
    const uploadImage = vi.fn(() => new Promise<{ markdownSnippet: string }>((resolve) => { finish = resolve }))
    const { container } = render(<DocEditor initialContent="x" initialHash="h" title="T" canEdit save={save}
      loadLatest={loadLatest} uploadImage={uploadImage} onSaved={vi.fn()} onCancel={vi.fn()} />)
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['a'], 'a.png', { type: 'image/png' })] } })

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled())
    finish({ markdownSnippet: '![a](u)' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toContain('![a|400](u)')
  })
})
