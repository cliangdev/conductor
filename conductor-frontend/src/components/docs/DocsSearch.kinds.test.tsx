import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('@/lib/docs-api', () => ({ searchDocs: vi.fn() }))

import { searchDocs } from '@/lib/docs-api'
import { DocSearch } from './DocSearch'

const RESULTS = [
  { id: 'doc-1', title: 'Retry policy', folderId: 'f1', snippet: 'idempotency in docs', kind: 'project_doc', location: 'Plans/Retry policy', link: '/app/projects/proj-1/docs/doc-1' },
  { id: 'wid-1', title: 'prd.md', folderId: null, snippet: 'idempotency in a PRD', kind: 'work_item_document', location: 'PRJ-12 / prd.md', link: '/app/projects/proj-1/engineering/issues/PRJ-12?doc=prd.md' },
  { id: 'pg-1', title: 'Payments', folderId: null, snippet: 'idempotency in the wiki', kind: 'wiki_page', location: 'notes/payments.md', link: '/app/projects/proj-1/knowledge/page?path=notes%2Fpayments.md' },
]

async function typeQuery(text: string) {
  fireEvent.change(screen.getByPlaceholderText('Search docs...'), { target: { value: text } })
}

describe('DocSearch kinds', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(searchDocs as ReturnType<typeof vi.fn>).mockResolvedValue(RESULTS)
  })

  it('shows results of all three kinds with their kind and location', async () => {
    render(<DocSearch projectId="proj-1" token="t" onResultSelect={vi.fn()} onOpenLink={vi.fn()} />)
    await typeQuery('idempotency')

    await screen.findByText('prd.md')
    expect(searchDocs).toHaveBeenCalledWith('proj-1', 'idempotency', 't', 'all')
    expect(screen.getByText(/PRJ-12 \/ prd\.md/)).toBeTruthy()
    expect(screen.getByText(/Plans\/Retry policy/)).toBeTruthy()
    expect(screen.getByText(/notes\/payments\.md/)).toBeTruthy()
    expect(screen.getByText('Work Item')).toBeTruthy()
  })

  it('searches again with the chosen kind when a filter is picked', async () => {
    render(<DocSearch projectId="proj-1" token="t" onResultSelect={vi.fn()} onOpenLink={vi.fn()} />)
    await typeQuery('idempotency')
    await screen.findByText('prd.md')

    fireEvent.click(screen.getByRole('button', { name: 'Work Items' }))

    await waitFor(() => expect(searchDocs).toHaveBeenLastCalledWith('proj-1', 'idempotency', 't', 'work_item_document'))
    expect(screen.getByRole('button', { name: 'Work Items' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('opens a Project Doc by id and a Work Item document or wiki page by its link', async () => {
    const onResultSelect = vi.fn()
    const onOpenLink = vi.fn()
    render(<DocSearch projectId="proj-1" token="t" onResultSelect={onResultSelect} onOpenLink={onOpenLink} />)
    await typeQuery('idempotency')
    await screen.findByText('prd.md')

    fireEvent.click(screen.getByText('Retry policy'))
    expect(onResultSelect).toHaveBeenCalledWith('doc-1')

    await typeQuery('idempotency ')
    await screen.findByText('prd.md')
    fireEvent.click(screen.getByText('prd.md'))
    expect(onOpenLink).toHaveBeenCalledWith('/app/projects/proj-1/engineering/issues/PRJ-12?doc=prd.md')
    expect(onResultSelect).toHaveBeenCalledTimes(1)
  })
})
