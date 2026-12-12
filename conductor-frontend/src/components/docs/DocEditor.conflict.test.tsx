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
vi.mock('@/lib/docs-api', () => ({ updateDoc: vi.fn(), getDoc: vi.fn() }))

import { DocEditor } from './DocEditor'
import { getDoc, updateDoc } from '@/lib/docs-api'
import type { ProjectDoc } from '@/lib/docs-api'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const doc = { id: 'd1', title: 'Runbook', content: 'version four', contentHash: 'hash-4' } as unknown as ProjectDoc
const newer = { ...doc, content: 'version five', contentHash: 'hash-5' } as unknown as ProjectDoc
const conflict = Object.assign(new Error('changed'), { status: 409, detail: 'changed' })

function setup() {
  const onSaved = vi.fn()
  render(<DocEditor doc={doc} projectId="p1" token="t" canEdit onSaved={onSaved} onCancel={vi.fn()} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mine' } })
  return { onSaved }
}

describe('DocEditor save conflict (AC-P0-3.1, AC-P0-3.2)', () => {
  beforeEach(() => {
    sessionStorage.clear()
    vi.resetAllMocks()
  })

  it('saves naming the hash it loaded', async () => {
    vi.mocked(updateDoc).mockResolvedValue(doc)
    const { onSaved } = setup()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(updateDoc).toHaveBeenCalledWith('p1', 'd1', 'mine', 't', 'hash-4')
  })

  it('a refused save shows the changed prompt with Reload and Replace with mine, and does not close the editor', async () => {
    vi.mocked(updateDoc).mockRejectedValue(conflict)
    const { onSaved } = setup()

    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('This doc changed since you opened it')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Replace with mine' })).toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('Reload loads the newer version into the editor and the next save names its hash', async () => {
    vi.mocked(updateDoc).mockRejectedValueOnce(conflict).mockResolvedValueOnce(newer)
    vi.mocked(getDoc).mockResolvedValue(newer)
    setup()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Reload' }))

    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('version five'))
    expect(screen.queryByText('This doc changed since you opened it')).not.toBeInTheDocument()

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'version five, edited' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(updateDoc).toHaveBeenCalledTimes(2))
    expect(updateDoc).toHaveBeenLastCalledWith('p1', 'd1', 'version five, edited', 't', 'hash-5')
  })

  it('Replace with mine saves my text over the newer hash', async () => {
    vi.mocked(updateDoc).mockRejectedValueOnce(conflict).mockResolvedValueOnce(doc)
    vi.mocked(getDoc).mockResolvedValue(newer)
    const { onSaved } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Replace with mine' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(updateDoc).toHaveBeenLastCalledWith('p1', 'd1', 'mine', 't', 'hash-5')
  })
})
