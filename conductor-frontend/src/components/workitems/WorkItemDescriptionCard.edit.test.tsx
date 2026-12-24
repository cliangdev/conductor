import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { WorkflowView } from '@/types/workItem'
import { WorkItemDescriptionCard } from './WorkItemDescriptionCard'
import { allowDocumentDrafts } from './useDocumentDraft'

const { isDesktop, showToast, setFullscreen } = vi.hoisted(() => ({
  isDesktop: vi.fn(() => true), showToast: vi.fn(), setFullscreen: vi.fn(),
}))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => isDesktop() }))
vi.mock('@/components/ui/toast', async () => {
  const actual = await vi.importActual<typeof import('@/components/ui/toast')>('@/components/ui/toast')
  return { ...actual, useToast: () => ({ showToast }), toastError: vi.fn() }
})
vi.mock('@/contexts/EditorChromeContext', () => ({
  useEditorChrome: () => ({ fullscreen: false, setFullscreen }),
}))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

let patchBodies: unknown[] = []
let rejection: { status: number; detail: string } | null = null
const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
  patchBodies.push(JSON.parse(String(init?.body ?? '{}')))
  if (rejection)
    return {
      ok: false, status: rejection.status,
      headers: { get: () => 'application/json' },
      json: async () => ({ detail: rejection!.detail }),
    }
  return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) }
})

const ENGINEERING: WorkflowView = {
  slug: 'ENGINEERING', noun: 'Issue', area: 'ENGINEERING', defaultView: 'list', version: 1,
  types: ['ISSUE'], assetTypes: [],
  statuses: [
    { id: 'OPEN', label: 'Open', category: 'in_progress' },
    { id: 'IN_REVIEW', label: 'In Review', category: 'in_progress' },
    { id: 'APPROVED', label: 'Approved', category: 'in_progress' },
  ],
  transitions: [{ from: 'IN_REVIEW', to: 'APPROVED', label: 'Approve', requiresReview: true }],
}

beforeEach(() => {
  patchBodies = []
  rejection = null
  showToast.mockClear()
  setFullscreen.mockClear()
  fetchMock.mockClear()
  isDesktop.mockReturnValue(true)
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.test')
  vi.stubGlobal('fetch', fetchMock)
})

function renderCard(props: Partial<React.ComponentProps<typeof WorkItemDescriptionCard>> = {}) {
  const onSaved = vi.fn()
  const cardElement = () => (
    <WorkItemDescriptionCard
      projectId="p" workItemId="w" token="t"
      description="Old **text**" status="OPEN" workflowView={ENGINEERING}
      isCaption={false} canEdit onSaved={onSaved} {...props}
    />
  )
  const view = render(cardElement())
  return { onSaved, rerender: view.rerender, unmount: view.unmount, cardElement }
}

describe('WorkItemDescriptionCard markdown editing (AC-P0-9.4)', () => {
  it('TP-60: a frozen description does not open the editor and shows the frozen reason', () => {
    renderCard({ status: 'IN_REVIEW' })
    expect(screen.getByText(/locked while this issue is In Review/i)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Edit/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('edits in the markdown editor and saves with an explicit Save', async () => {
    const { onSaved } = renderCard()
    await userEvent.click(screen.getByRole('button', { name: /Edit/i }))
    expect(screen.getByRole('region', { name: 'Editing description' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'New **words**' } })
    expect(patchBodies).toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('New **words**'))
    expect(patchBodies).toEqual([{ description: 'New **words**' }])
    expect(screen.queryByRole('region', { name: 'Editing description' })).not.toBeInTheDocument()
  })

  it.each([409, 422, 500])('TP-64: a %i save keeps the editor and the text and shows the error toast, not the conflict dialog', async (status) => {
    rejection = { status, detail: 'Description is locked' }
    const { onSaved } = renderCard()
    await userEvent.click(screen.getByRole('button', { name: /Edit/i }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mine' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(showToast).toHaveBeenCalled())
    if (status !== 409) expect(showToast.mock.calls[0]).toEqual(['Description is locked', 'error'])
    expect(onSaved).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox')).toHaveValue('mine')
    if (status !== 409) expect(screen.queryByText(/changed since you opened it/i)).not.toBeInTheDocument()
  })

  it('on a phone, a description edit uses the plain textarea and saves via PATCH', async () => {
    isDesktop.mockReturnValue(false)
    const { onSaved } = renderCard()
    await userEvent.click(screen.getByRole('button', { name: /Edit/i }))
    expect(screen.queryByRole('region', { name: /Editing/ })).not.toBeInTheDocument()
    const box = screen.getByLabelText('Description')
    expect(box.tagName).toBe('TEXTAREA')
    fireEvent.change(box, { target: { value: 'From a phone' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('From a phone'))
    expect(patchBodies).toEqual([{ description: 'From a phone' }])
  })

  it('on a phone, a frozen description still offers no edit', () => {
    isDesktop.mockReturnValue(false)
    renderCard({ status: 'IN_REVIEW' })
    expect(screen.queryByRole('button', { name: /Edit/i })).not.toBeInTheDocument()
  })

  it('a network failure with no body shows "Could not update the description", not the document wording', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const { onSaved } = renderCard()
    await userEvent.click(screen.getByRole('button', { name: /Edit/i }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mine' } })
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(showToast).toHaveBeenCalled())
    expect(showToast.mock.calls[0]).toEqual(['Could not update the description', 'error'])
    expect(onSaved).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox')).toHaveValue('mine')
  })

  it('keeps the plain textarea for a Post caption, also on a phone', async () => {
    isDesktop.mockReturnValue(false)
    renderCard({ isCaption: true, description: 'Caption' })
    await userEvent.click(screen.getByRole('button', { name: /Edit/i }))
    expect(screen.getByLabelText('Caption').tagName).toBe('TEXTAREA')
    expect(screen.queryByRole('region', { name: /Editing/ })).not.toBeInTheDocument()
  })

  it('offers no fullscreen control and ignores the fullscreen shortcuts', async () => {
    renderCard()
    await userEvent.click(screen.getByRole('button', { name: /Edit/i }))
    expect(screen.queryByTitle(/Fullscreen/)).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'F11' })
    fireEvent.keyDown(window, { key: 'F', ctrlKey: true, shiftKey: true })
    expect(setFullscreen).not.toHaveBeenCalled()
  })

  it('keeps the editor chosen at Edit when the screen is resized mid-edit', async () => {
    const { rerender, cardElement } = renderCard()
    await userEvent.click(screen.getByRole('button', { name: /Edit/i }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'typed' } })
    isDesktop.mockReturnValue(false)
    rerender(cardElement())
    // Not swapped for the textarea: the markdown editor stays mounted (it shows its own phone notice)...
    expect(screen.getByRole('region', { name: 'Editing description' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Description')).not.toBeInTheDocument()
    // ...and the typed text is still there when the screen is wide again.
    isDesktop.mockReturnValue(true)
    rerender(cardElement())
    expect(screen.getByRole('textbox')).toHaveValue('typed')
  })

  it.each([[true, 'What should this post say?'], [false, 'What is this issue about?']])(
    'the plain editor (caption: %s) takes no typing while it saves', async (isCaption, placeholder) => {
      isDesktop.mockReturnValue(false)
      renderCard({ isCaption })
      await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
      const box = screen.getByPlaceholderText(placeholder)
      let answer!: (v: unknown) => void
      fetchMock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve as never }) as never)
      fireEvent.change(box, { target: { value: 'new text' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save' }))
      expect(box).toHaveAttribute('readonly')
      answer({ ok: false, status: 500, headers: { get: () => 'application/json' }, json: async () => ({ detail: 'no' }) })
      await waitFor(() => expect(box).not.toHaveAttribute('readonly'))
      expect(box).toHaveValue('new text')
    })

  it.each([[true, false], [false, true], [false, false]])(
    'unsaved text comes back after the card left the page (caption %s, desktop %s)', async (isCaption, desktop) => {
      localStorage.clear()
      allowDocumentDrafts()
      isDesktop.mockReturnValue(desktop)
      const { unmount } = renderCard({ isCaption, userId: 'user-1' })
      await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
      fireEvent.change(screen.getByRole('textbox'), { target: { value: 'several paragraphs' } })
      unmount() // Activity, History or another page

      const { onSaved } = renderCard({ isCaption, userId: 'user-1' })
      await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
      expect(screen.getByRole('textbox')).toHaveValue('Old **text**')
      await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
      expect(screen.getByRole('textbox')).toHaveValue('several paragraphs')
      await userEvent.click(screen.getByRole('button', { name: 'Save' }))
      await waitFor(() => expect(onSaved).toHaveBeenCalledWith('several paragraphs'))
      expect(localStorage.length).toBe(0)
    })

  it('says when the description changed since the draft, and Cancel drops typed text', async () => {
    localStorage.clear()
    const first = renderCard({ userId: 'user-1' })
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'mine' } })
    first.unmount()

    renderCard({ userId: 'user-1', description: 'theirs' })
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByRole('status')).toHaveTextContent('The description changed since this draft; saving will replace it.')
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Discard' }))
    expect(localStorage.length).toBe(0)
  })
})
