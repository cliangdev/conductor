import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor, cleanup } from '@testing-library/react'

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

import { CommentableHtmlDocument } from './CommentableHtmlDocument'

const w = window as unknown as { matchMedia?: unknown }
function media(...active: string[]) {
  w.matchMedia = (q: string) => ({
    matches: active.some((a) => q.includes(a)),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
  })
}

const baseProps = {
  content: '<html><body><h1>Report</h1></body></html>',
  documentId: 'doc-1',
  issueId: 'wi-1',
  projectId: 'proj-1',
  token: 'tok',
  currentUserId: 'u1',
}
const bridge = (data: Record<string, unknown>) => ({ source: 'conductor-bridge', ...data })
const selection = {
  type: 'selection',
  exact: '20 of 26',
  prefix: 'Reached ',
  suffix: ' users',
  sectionId: 'funnel',
  sectionTitle: 'The funnel',
  rect: { top: 10, left: 20, right: 120, bottom: 30, width: 100, height: 20 },
}

async function commentFlow(): Promise<{ anchor: unknown }> {
  apiGet.mockResolvedValue([])
  const { container } = render(<CommentableHtmlDocument {...baseProps} />)
  await waitFor(() => expect(apiGet).toHaveBeenCalled())
  await act(async () => {})
  const win = container.querySelector('iframe')!.contentWindow!
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data: bridge(selection), source: win, origin: 'null' }))
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Comment' }))
  const box = await screen.findByRole('textbox', { name: 'Comment text' })
  fireEvent.change(box, { target: { value: 'hello' } })
  fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
  await waitFor(() => expect(apiPost).toHaveBeenCalled())
  return apiPost.mock.calls[apiPost.mock.calls.length - 1][1]
}

describe('CommentableHtmlDocument on a phone', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiPost.mockResolvedValue(undefined)
  })
  afterEach(() => {
    cleanup()
    delete w.matchMedia
  })

  it('saves the same anchor from the phone sheet as the desktop popover does, via a 44px Comment button', async () => {
    media()
    const desktop = await commentFlow()
    cleanup()
    vi.clearAllMocks()
    apiPost.mockResolvedValue(undefined)

    media('max-width: 767px')
    const phone = await commentFlow()
    expect(phone.anchor).toEqual(desktop.anchor)
    expect(phone.anchor).toMatchObject({ exact: '20 of 26' })
  })

  it('gives the Comment button a 44px touch target below md', async () => {
    media('max-width: 767px')
    apiGet.mockResolvedValue([])
    const { container } = render(<CommentableHtmlDocument {...baseProps} />)
    await act(async () => {})
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', { data: bridge(selection), source: container.querySelector('iframe')!.contentWindow!, origin: 'null' })
      )
    })
    expect((await screen.findByRole('button', { name: 'Comment' })).className).toContain('max-md:min-h-11')
  })
})
