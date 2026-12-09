import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within, act, cleanup } from '@testing-library/react'

const { apiGet, apiPost, apiPatch, apiDelete } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiDelete: vi.fn(),
}))
vi.mock('@/lib/api', () => ({
  apiGet,
  apiPost,
  apiPatch,
  apiDelete,
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))
vi.mock('@/components/ui/toast', () => ({ toastError: vi.fn() }))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: () => (
    <div data-testid="markdown">
      <p data-line-start="3" data-line-end="3">
        Ship the thing by Friday.
      </p>
      <p data-line-start="5" data-line-end="5">
        Second paragraph here.
      </p>
    </div>
  ),
}))

import { CommentableDocument } from './CommentableDocument'
import type { Comment } from './types'

const w = window as unknown as { matchMedia?: unknown }
function media(...active: string[]) {
  w.matchMedia = (q: string) => ({
    matches: active.some((a) => q.includes(a)),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })
}
const PHONE = 'max-width: 767px'

function comment(over: Partial<Comment> & { id: string }): Comment {
  return {
    documentId: 'doc-1',
    kind: 'QUOTE',
    status: 'OPEN',
    authorId: 'u9',
    authorName: 'Sam',
    authorKind: 'USER',
    content: `comment ${over.id}`,
    createdAt: '2026-10-01T00:00:00Z',
    replies: [],
    ...over,
  }
}

const baseProps = {
  content: '# Goals\n\nShip the thing by Friday.\n\nSecond paragraph here.\n',
  target: { projectId: 'proj-1', workItemId: 'wi-1', documentId: 'doc-1' },
  token: 'tok',
  currentUserId: 'u1',
  contentHash: 'h1',
}

async function renderDoc(comments: Comment[] = []) {
  apiGet.mockImplementation(async (url: string) => (url.includes('/comments?') ? comments : []))
  render(<CommentableDocument {...baseProps} />)
  await waitFor(() => expect(apiGet).toHaveBeenCalled())
  await act(async () => {})
}

function selectInParagraph(text: string) {
  const p = screen.getByTestId('markdown').querySelectorAll('p')[0]
  const node = p.firstChild as Text
  const start = node.data.indexOf(text)
  window.getSelection()!.setBaseAndExtent(node, start, node, start + text.length)
  fireEvent.mouseUp(p)
}

async function commentOnSelection(text: string) {
  selectInParagraph('the thing')
  fireEvent.click(await screen.findByRole('button', { name: 'Comment on selection' }))
  const box = await screen.findByRole('textbox')
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
  await waitFor(() => expect(apiPost).toHaveBeenCalled())
  return apiPost.mock.calls[apiPost.mock.calls.length - 1][1]
}

describe('CommentableDocument on a phone (markdown)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiPost.mockResolvedValue(comment({ id: 'new', anchor: { exact: 'the thing' } }))
    apiPatch.mockResolvedValue(undefined)
  })
  afterEach(() => {
    cleanup()
    delete w.matchMedia
    window.getSelection()?.removeAllRanges()
  })

  it('saves the same anchor from the phone sheet as the desktop popover does', async () => {
    media()
    await renderDoc()
    const desktop = await commentOnSelection('hello')
    cleanup()
    vi.clearAllMocks()
    apiPost.mockResolvedValue(comment({ id: 'new', anchor: { exact: 'the thing' } }))

    media(PHONE)
    await renderDoc()
    const phone = await commentOnSelection('hello')
    expect(phone.anchor).toEqual(desktop.anchor)
    expect(phone.anchor.exact).toBe('the thing')
  })

  it('makes the floating Comment button a 44px touch target', async () => {
    media(PHONE)
    await renderDoc()
    selectInParagraph('the thing')
    const button = await screen.findByRole('button', { name: 'Comment on selection' })
    expect(button.className).toContain('max-md:min-h-11')
  })

  it('shows a gutter marker per thread with a 44px hit area and a 36px visual', async () => {
    media(PHONE)
    await renderDoc([comment({ id: 'c1', anchor: { exact: 'Ship the thing' } })])
    const marker = document.querySelector('[data-marker-id="c1"]') as HTMLElement
    expect(marker).toBeInTheDocument()
    expect(marker.style.width).toBe('44px')
    expect(marker.style.height).toBe('44px')
    expect((marker.firstChild as HTMLElement).style.width).toBe('36px')
  })

  it('has no gutter markers or rail on desktop', async () => {
    media()
    await renderDoc([comment({ id: 'c1', anchor: { exact: 'Ship the thing' } })])
    expect(document.querySelector('[data-marker-id]')).toBeNull()
    expect(document.getElementById('document-comment-markers')).toBeNull()
  })

  it('opens the thread in a bottom sheet from its marker, where the user can reply and resolve', async () => {
    media(PHONE)
    await renderDoc([comment({ id: 'c1', anchor: { exact: 'Ship the thing' }, content: 'first thread' })])
    fireEvent.click(document.querySelector('[data-marker-id="c1"]')!)
    const sheet = await screen.findByRole('dialog')
    expect(sheet.className).toContain('bottom-0')
    expect(within(sheet).getByText('first thread')).toBeInTheDocument()

    apiPost.mockResolvedValue({ id: 'r1', authorId: 'u1', authorName: 'Me', content: 'thanks', createdAt: '2026-10-01T01:00:00Z' })
    const reply = within(sheet).getByRole('textbox', { name: 'Reply' })
    fireEvent.change(reply, { target: { value: 'thanks' } })
    fireEvent.keyDown(reply, { key: 'Enter', metaKey: true })
    await waitFor(() => expect(apiPost).toHaveBeenCalled())
    expect(JSON.stringify(apiPost.mock.calls[0])).toContain('thanks')

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Resolve' }))
    await waitFor(() => expect(apiPatch).toHaveBeenCalled())
  })

  it('has no hover-only controls: nothing in the document is hidden until hover without a md: gate', async () => {
    media(PHONE)
    await renderDoc([comment({ id: 'c1', anchor: { exact: 'Ship the thing' } })])
    fireEvent.click(document.querySelector('[data-marker-id="c1"]')!)
    const sheet = await screen.findByRole('dialog')
    const hidden = [document.body, sheet]
      .flatMap((r) => Array.from(r.querySelectorAll<HTMLElement>('*')))
      .filter((el) => /(^|\s)(opacity-0|group-hover:opacity-100)(\s|$)/.test(el.className?.toString() ?? ''))
    expect(hidden).toEqual([])
  })
})
