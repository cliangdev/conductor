import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { KnowledgeDomainDto } from '@/lib/knowledge-api'

const mockShowToast = vi.fn()

vi.mock('@/components/ui/toast', () => ({
  useToast: () => ({ showToast: mockShowToast }),
}))

let submitBehavior: () => Promise<{ sourceId: string; status: string }> = () =>
  Promise.resolve({ sourceId: 's1', status: 'ACCEPTED' })
let submitArgs: unknown[] = []

function domain(slug: string, state: KnowledgeDomainDto['state']): KnowledgeDomainDto {
  return { slug, displayName: slug.toUpperCase(), state } as KnowledgeDomainDto
}

vi.mock('@/lib/knowledge-api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/knowledge-api')>('@/lib/knowledge-api')
  return {
    ...actual,
    listKnowledgeDomains: () => Promise.resolve([domain('eng', 'ACTIVE'), domain('old', 'DISMISSED')]),
    submitKnowledgeSource: (...args: unknown[]) => {
      submitArgs = args
      return submitBehavior()
    },
  }
})

import { AddToKnowledgeDialog } from './AddToKnowledgeDialog'

function fill(title: string, note: string) {
  fireEvent.change(screen.getByLabelText('Title'), { target: { value: title } })
  fireEvent.change(screen.getByLabelText('Note'), { target: { value: note } })
}

describe('AddToKnowledgeDialog', () => {
  beforeEach(() => {
    mockShowToast.mockClear()
    submitArgs = []
    submitBehavior = () => Promise.resolve({ sourceId: 's1', status: 'ACCEPTED' })
  })

  it('rejects an empty title or note without calling the API', () => {
    render(<AddToKnowledgeDialog projectId="p1" token="tok" onClose={vi.fn()} />)
    fill('  ', 'body')
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
    expect(screen.getByText(/add a title and a note/i)).toBeInTheDocument()
    expect(submitArgs).toEqual([])
  })

  it('lists only ACTIVE areas', async () => {
    render(<AddToKnowledgeDialog projectId="p1" token="tok" onClose={vi.fn()} />)
    await screen.findByRole('option', { name: 'ENG' })
    expect(screen.queryByRole('option', { name: 'OLD' })).toBeNull()
  })

  it('submits a manual note, toasts and closes', async () => {
    const onClose = vi.fn()
    render(<AddToKnowledgeDialog projectId="p1" token="tok" onClose={onClose} />)
    fill(' Launch plan ', ' Ship on Friday ')
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))

    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(submitArgs).toEqual([
      'p1',
      'tok',
      {
        title: 'Launch plan',
        payload: 'Ship on Friday',
        sourceType: 'conductor.manual.note',
        occurredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        dedupKey: expect.stringMatching(/^manual-note:.+/),
      },
    ])
    expect(mockShowToast).toHaveBeenCalledWith(expect.stringMatching(/waiting for the librarian/i))
  })

  it('passes the chosen area as domain', async () => {
    render(<AddToKnowledgeDialog projectId="p1" token="tok" onClose={vi.fn()} />)
    await screen.findByRole('option', { name: 'ENG' })
    fill('T', 'N')
    fireEvent.change(screen.getByLabelText('Area'), { target: { value: 'eng' } })
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
    await waitFor(() => expect(submitArgs.length).toBe(3))
    expect((submitArgs[2] as { domain?: string }).domain).toBe('eng')
  })

  it('shows the API error and stays open', async () => {
    submitBehavior = () => Promise.reject(new Error('boom'))
    const onClose = vi.fn()
    render(<AddToKnowledgeDialog projectId="p1" token="tok" onClose={onClose} />)
    fill('T', 'N')
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
    expect(await screen.findByText(/boom|failed to add/i)).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('uses a different dedupKey for each dialog open', async () => {
    const keys: string[] = []
    for (let i = 0; i < 2; i++) {
      const { unmount } = render(<AddToKnowledgeDialog projectId="p1" token="tok" onClose={vi.fn()} />)
      fill('T', 'N')
      fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
      await waitFor(() => expect(submitArgs.length).toBe(3))
      keys.push((submitArgs[2] as { dedupKey: string }).dedupKey)
      submitArgs = []
      unmount()
    }
    expect(keys[0]).not.toBe(keys[1])
  })

  it('toasts "Already added" on DUPLICATE and closes', async () => {
    submitBehavior = () => Promise.resolve({ sourceId: 's1', status: 'DUPLICATE' })
    const onClose = vi.fn()
    render(<AddToKnowledgeDialog projectId="p1" token="tok" onClose={onClose} />)
    fill('T', 'N')
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(mockShowToast).toHaveBeenCalledWith(expect.stringMatching(/already added/i))
  })

  it('shows a 409 detail inline and stays open', async () => {
    submitBehavior = () =>
      Promise.reject({ status: 409, detail: 'Knowledge is not enabled for this workspace' })
    const onClose = vi.fn()
    render(<AddToKnowledgeDialog projectId="p1" token="tok" onClose={onClose} />)
    fill('T', 'N')
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
    expect(await screen.findByText('Knowledge is not enabled for this workspace')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('ignores Escape while a submit is in flight', async () => {
    let resolve!: (v: { sourceId: string; status: string }) => void
    submitBehavior = () => new Promise((r) => { resolve = r })
    const onClose = vi.fn()
    render(<AddToKnowledgeDialog projectId="p1" token="tok" onClose={onClose} />)
    fill('T', 'N')
    fireEvent.click(screen.getByRole('button', { name: /^add$/i }))
    await screen.findByRole('button', { name: /adding/i })
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    resolve({ sourceId: 's1', status: 'ACCEPTED' })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })
})
