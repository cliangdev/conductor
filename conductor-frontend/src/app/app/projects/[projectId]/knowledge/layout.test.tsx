import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { vi } from 'vitest'
import type { KnowledgePageView } from '@/lib/knowledge-api'

// Plain (non-vi.fn) stub so rejected-promise paths aren't flagged as unhandled.
let countsBehavior: () => Promise<{ knowledgeEnabled?: boolean }> = () => Promise.resolve({ knowledgeEnabled: true })
let getKnowledgeIndexBehavior: () => Promise<KnowledgePageView> = () =>
  Promise.resolve({ path: 'index.md', version: 0, type: 'index', content: '# Index\n' })

const push = vi.fn()
let pathname = '/app/projects/proj-1/knowledge'
const searchParams = new URLSearchParams()

vi.mock('next/navigation', () => ({
  useParams: () => ({ projectId: 'proj-1' }),
  useRouter: () => ({ push }),
  usePathname: () => pathname,
  useSearchParams: () => searchParams,
}))

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'token' }),
}))

vi.mock('@/lib/knowledge-api', async () => ({
  // Preserve real exports (KNOWLEDGE_LIBRARIAN_SLUG etc.) — components under test import
  // constants from this module, not just the network functions overridden below.
  ...(await vi.importActual<typeof import('@/lib/knowledge-api')>('@/lib/knowledge-api')),
  getKnowledgeSourceCounts: () => countsBehavior(),
  getKnowledgeIndex: (...args: unknown[]) => getKnowledgeIndexBehavior.call(null, ...(args as [])),
}))

vi.mock('@/components/knowledge/KnowledgeSearch', () => ({
  KnowledgeSearch: () => <div data-testid="knowledge-search" />,
}))

vi.mock('@/components/knowledge/KnowledgeRailFooter', () => ({
  KnowledgeRailFooter: ({ hasContent }: { hasContent?: boolean }) => (
    <div data-testid="knowledge-rail-footer" data-has-content={String(hasContent)} />
  ),
}))

import KnowledgeLayout from './layout'

describe('KnowledgeLayout rail', () => {
  beforeEach(() => {
    push.mockClear()
    pathname = '/app/projects/proj-1/knowledge'
    searchParams.delete('path')
    countsBehavior = () => Promise.resolve({ knowledgeEnabled: true })
    getKnowledgeIndexBehavior = () =>
      Promise.resolve({ path: 'index.md', version: 0, type: 'index', content: '# Index\n' })
  })

  it('marks the Home button as the current page via aria-current', async () => {
    render(<KnowledgeLayout>content</KnowledgeLayout>)
    const homeButton = await screen.findByRole('button', { name: /home/i })
    expect(homeButton).toHaveAttribute('aria-current', 'page')

    const activityButton = screen.getByRole('button', { name: /activity/i })
    expect(activityButton).not.toHaveAttribute('aria-current')
  })

  it('marks the Activity button as current when viewing the Activity page', async () => {
    pathname = '/app/projects/proj-1/knowledge/activity'
    render(<KnowledgeLayout>content</KnowledgeLayout>)

    const activityButton = await screen.findByRole('button', { name: /activity/i })
    expect(activityButton).toHaveAttribute('aria-current', 'page')
    const homeButton = screen.getByRole('button', { name: /home/i })
    expect(homeButton).not.toHaveAttribute('aria-current')
  })

  it('links to the Workspace trash', async () => {
    render(<KnowledgeLayout>content</KnowledgeLayout>)
    fireEvent.click(await screen.findByRole('button', { name: /trash/i }))
    expect(push).toHaveBeenCalledWith('/app/projects/proj-1/trash')
  })

  it('navigates to the Activity page on click', async () => {
    render(<KnowledgeLayout>content</KnowledgeLayout>)
    const activityButton = await screen.findByRole('button', { name: /activity/i })

    fireEvent.click(activityButton)

    expect(push).toHaveBeenCalledWith('/app/projects/proj-1/knowledge/activity')
  })

  it('shows a quiet empty tree (no error) when the index loads with zero pages', async () => {
    render(<KnowledgeLayout>content</KnowledgeLayout>)
    await waitFor(() => expect(screen.queryByText(/couldn.t load/i)).not.toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('passes hasContent=false to the footer when the index has no content pages', async () => {
    render(<KnowledgeLayout>content</KnowledgeLayout>)
    await waitFor(() =>
      expect(screen.getByTestId('knowledge-rail-footer')).toHaveAttribute('data-has-content', 'false'),
    )
  })

  it('passes hasContent=true to the footer once the index has a content page', async () => {
    getKnowledgeIndexBehavior = () =>
      Promise.resolve({
        path: 'index.md',
        version: 0,
        type: 'index',
        content: '* [Design Doc](/architecture/design.md) (type: architecture)\n',
      })
    render(<KnowledgeLayout>content</KnowledgeLayout>)
    await waitFor(() =>
      expect(screen.getByTestId('knowledge-rail-footer')).toHaveAttribute('data-has-content', 'true'),
    )
  })

  it('filters schema-type pages out of the rail tree', async () => {
    getKnowledgeIndexBehavior = () =>
      Promise.resolve({
        path: 'index.md',
        version: 0,
        type: 'index',
        content:
          '* [Schema Guide](/_schema.md) (type: schema)\n' +
          '* [Design Doc](/architecture/design.md) (type: architecture)\n',
      })
    render(<KnowledgeLayout>content</KnowledgeLayout>)

    expect(await screen.findByText('Design Doc')).toBeInTheDocument()
    expect(screen.queryByText('Schema Guide')).not.toBeInTheDocument()
  })

  it('shows an error notice with a Retry button when the index fetch fails, and recovers on retry', async () => {
    getKnowledgeIndexBehavior = () => Promise.reject(new Error('network down'))
    render(<KnowledgeLayout>content</KnowledgeLayout>)

    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t load knowledge pages/i)
    const retryButton = screen.getByRole('button', { name: /retry/i })

    getKnowledgeIndexBehavior = () =>
      Promise.resolve({
        path: 'index.md',
        version: 0,
        type: 'index',
        content: '* [Schema Guide](/_schema.md) (type: project)\n',
      })
    fireEvent.click(retryButton)

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(await screen.findByText('Schema Guide')).toBeInTheDocument()
  })

  it('shows Ask only while Knowledge is enabled; Agent memory always', async () => {
    countsBehavior = () => Promise.resolve({ knowledgeEnabled: false })
    render(<KnowledgeLayout>content</KnowledgeLayout>)
    await screen.findByRole('button', { name: /agent memory/i })
    await waitFor(() => expect(screen.queryByRole('button', { name: /^ask$/i })).not.toBeInTheDocument())
  })

  it('shows Ask when Knowledge is enabled', async () => {
    render(<KnowledgeLayout>content</KnowledgeLayout>)
    expect(await screen.findByRole('button', { name: /^ask$/i })).toBeInTheDocument()
  })
})
