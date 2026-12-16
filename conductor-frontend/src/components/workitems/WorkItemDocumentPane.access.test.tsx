import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'

const state = vi.hoisted(() => ({ desktop: true, role: 'ADMIN', assetTypes: [] as string[] }))
vi.mock('@/lib/useBreakpoint', () => ({
  useIsDesktop: () => state.desktop,
  useBreakpoint: () => ({ isDesktop: state.desktop, isMobile: !state.desktop }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ accessToken: 'token', user: { id: 'user-1' } }),
}))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div data-testid="markdown">{content}</div>,
}))
vi.mock('@/components/layout/CommandPalette', () => ({ registerPaletteActions: () => () => {} }))
vi.mock('@/lib/workflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/workflows')>()
  const view = () => ({
    slug: 'ENGINEERING', noun: 'PRD', area: 'ENGINEERING', defaultView: 'list', version: 1,
    types: ['PRD'], statuses: [], transitions: [], assetTypes: state.assetTypes,
  })
  return { ...actual, useWorkflowView: () => view(), useWorkflowViewSettled: () => ({ view: view(), settled: true }) }
})

const ISSUE = { id: 'wi-1', title: 'My PRD', type: 'PRD', status: 'DRAFT', displayId: 'COND-42', createdBy: 'user-2',
  createdAt: '2026-07-01T00:00:00Z', updatedAt: '2026-07-10T00:00:00Z', workflow: 'ENGINEERING' }
const DOCS = [{ id: 'doc-1', filename: 'prd.md', contentType: 'text/markdown', content: 'THE BODY' }]

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    if (/\/work-items\/[^/]+$/.test(url)) return Promise.resolve(ISSUE)
    if (url.includes('/documents')) return Promise.resolve(DOCS)
    if (url.includes('/members')) {
      return Promise.resolve([{ userId: 'user-1', role: state.role, roles: [state.role], name: 'Ada', email: 'a@x.com' }])
    }
    return Promise.resolve([])
  },
  apiPost: vi.fn(), apiPatch: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { WorkItemDetailView } from './WorkItemDetailView'
import { invalidateMembersCache } from '@/lib/workflows'

async function open() {
  render(<WorkItemDetailView projectId="proj-1" workItemId="wi-1" slug="ENGINEERING" />)
  expect(await screen.findByRole('button', { name: 'History' })).toBeInTheDocument()
  // Roles arrive from the members fetch; let it settle so an absence is not just "not loaded yet".
  await act(async () => { await new Promise((r) => setTimeout(r, 100)) })
}

beforeEach(() => {
  state.desktop = true
  state.role = 'ADMIN'
  state.assetTypes = []
  localStorage.clear()
  invalidateMembersCache('proj-1')
})

describe('Edit control access', () => {
  it('shows Edit to an Admin on desktop (control case)', async () => {
    await open()
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
  })

  it('shows Edit to a Creator on desktop', async () => {
    state.role = 'CREATOR'
    await open()
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
  })

  it('TP-5: a Reviewer-only member sees no Edit control', async () => {
    state.role = 'REVIEWER'
    await open()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.getByTestId('markdown')).toHaveTextContent('THE BODY')
  })

  it('TP-7: below 768px there is no Edit control, and the document still reads', async () => {
    state.desktop = false
    await open()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.getByTestId('markdown')).toHaveTextContent('THE BODY')
  })

  it('TP-8: a Publishing Workflow item shows no Edit control', async () => {
    state.assetTypes = ['TIKTOK_VIDEO']
    await open()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
  })
})
