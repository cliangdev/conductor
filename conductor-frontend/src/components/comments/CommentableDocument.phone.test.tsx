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
import { docPaneClasses } from './docPane'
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

async function renderDoc(comments: Comment[] = [], extra: Partial<React.ComponentProps<typeof CommentableDocument>> = {}) {
  apiGet.mockImplementation(async (url: string) => (url.includes('/comments?') ? comments : []))
  render(<CommentableDocument {...baseProps} {...extra} />)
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

  it('renders toolbarAction at the end of the toolbar row', async () => {
    media()
    await renderDoc([], { toolbarAction: <button>Full view</button> })
    const hint = screen.getByText('Select text in the document to comment on it.')
    expect(hint.parentElement).toContainElement(screen.getByRole('button', { name: 'Full view' }))
  })

  it('scrolls the text inside a bordered pane that has the shared height', async () => {
    media()
    await renderDoc([], { paned: true })
    const pane = screen.getByTestId('document-pane')
    expect(pane.className).toContain('overflow-y-auto')
    expect(pane.className).toContain('md:overscroll-contain')
    expect(pane.className).not.toMatch(/(^|\s)overscroll-contain/)
    expect(pane.className).toContain('border-border')
    expect(pane.parentElement!.className).toContain(docPaneClasses(false))
    expect(pane.contains(screen.getByTestId('markdown'))).toBe(true)
  })

  it('uses the full-view height in full view', async () => {
    media()
    await renderDoc([], { fullView: true, paned: true })
    const cls = screen.getByTestId('document-pane').parentElement!.className
    expect(cls).toContain('--review-bar-h')
    expect(cls).toContain('100dvh-9rem')
  })

  it('reserves no markers column on a phone and no bubbles column on a tablet when there are no threads', async () => {
    media(PHONE)
    await renderDoc([], { paned: true })
    expect(document.getElementById('document-comment-markers')).toBeNull()
    cleanup()
    media('max-width: 1023px')
    await renderDoc([], { paned: true })
    expect(document.getElementById('document-comment-rail')).toBeNull()
  })

  it('shows the markers column on a phone and the bubbles column on a tablet once there is a thread', async () => {
    media(PHONE)
    await renderDoc([comment({ id: 'c1', anchor: { exact: 'Ship the thing' } })], { paned: true })
    expect(document.getElementById('document-comment-markers')).not.toBeNull()
    cleanup()
    media('max-width: 1023px')
    await renderDoc([comment({ id: 'c1', anchor: { exact: 'Ship the thing' } })], { paned: true })
    expect(document.getElementById('document-comment-rail')).not.toBeNull()
  })

  it('renders exactly as before without paned: no pane, text flows with the page, rail sticks', async () => {
    media()
    await renderDoc()
    expect(screen.queryByTestId('document-pane')).toBeNull()
    expect(document.getElementById('document-comment-rail')!.className).toContain('sticky')
  })

  it('keeps the unpaned phone markers column even with no threads, as before', async () => {
    media(PHONE)
    await renderDoc()
    expect(document.getElementById('document-comment-markers')!.className).toContain('sticky')
  })

  it('renders the Comment button inside the pane\'s scrolled content so it moves with the text', async () => {
    media()
    await renderDoc([], { paned: true })
    selectInParagraph('the thing')
    const button = await screen.findByRole('button', { name: 'Comment on selection' })
    expect(screen.getByTestId('document-pane').contains(button)).toBe(true)
    expect(screen.getByTestId('markdown').parentElement!.contains(button)).toBe(false)
  })

  it('renders the compose popover inside the pane\'s scrolled content, outside the anchored text', async () => {
    media()
    await renderDoc([], { paned: true })
    selectInParagraph('the thing')
    fireEvent.click(await screen.findByRole('button', { name: 'Comment on selection' }))
    const popover = await screen.findByTestId('comment-popover')
    expect(screen.getByTestId('document-pane').contains(popover)).toBe(true)
    expect(screen.getByTestId('markdown').parentElement!.contains(popover)).toBe(false)
  })
})
