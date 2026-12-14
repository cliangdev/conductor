import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('@/components/markdown/MermaidDiagram', () => ({ MermaidDiagram: () => null }))

const sum = (number: number): VersionSummary => ({
  number, author: { userId: 'u', label: 'Ana' }, source: 'web', createdAt: '2026-12-01T10:00:00Z',
} as VersionSummary)
const body = (n: number) => (n === 1 ? 'Hello old world' : 'Hello new world')
const content = (n: number): VersionContent => ({ version: sum(n), content: body(n) })
const page = { versions: [sum(2), sum(1)], nextCursor: null }

vi.mock('@/lib/document-versions-api', async (orig) => ({
  ...(await orig<typeof import('@/lib/document-versions-api')>()),
  listWorkItemDocumentVersions: async () => page,
  readWorkItemDocumentVersion: async (_p: string, _w: string, _f: string, n: number) => content(n),
}))
vi.mock('@/lib/docs-api', async (orig) => ({
  ...(await orig<typeof import('@/lib/docs-api')>()),
  listDocVersionPage: async () => ({ versions: [{ ...sum(2), id: 'id2' }, { ...sum(1), id: 'id1' }], nextCursor: null }),
  readDocVersion: async (_p: string, _d: string, id: string) => content(Number(id.slice(2))),
}))
vi.mock('@/lib/knowledge-api', async (orig) => ({
  ...(await orig<typeof import('@/lib/knowledge-api')>()),
  listKnowledgeRevisionPage: async () => page,
  readKnowledgeRevision: async (_p: string, _path: string, n: number) => content(n),
}))

import { WorkItemDocumentHistory } from './WorkItemDocumentHistory'
import { ProjectDocHistory } from './ProjectDocHistory'
import { KnowledgePageHistory } from './KnowledgePageHistory'

async function expectMarkedChange(container: HTMLElement) {
  await userEvent.click(await screen.findByRole('button', { name: /v2(?!\d)/ }))
  await screen.findByText(/^v2 · 2 edits since /)
  expect(container.querySelector('del')?.textContent).toBe('old')
  expect(container.querySelector('ins')?.textContent).toBe('new')
}

describe('history wrappers draw changes inline', () => {
  it('Work Item markdown document', async () => {
    const { container } = render(<WorkItemDocumentHistory projectId="p" workItemId="w" filename="prd.md" isHtml={false} token="t" onClose={() => {}} />)
    await expectMarkedChange(container)
  })
  it('Project Doc', async () => {
    const { container } = render(<ProjectDocHistory title="Spec" projectId="p" docId="d" token="t" onClose={() => {}} />)
    await expectMarkedChange(container)
  })
  it('Knowledge page', async () => {
    const { container } = render(<KnowledgePageHistory title="Page" projectId="p" path="a/b.md" token="t" onClose={() => {}} />)
    await expectMarkedChange(container)
  })
  it('Work Item HTML document is drawn in a frame with changes', async () => {
    render(<WorkItemDocumentHistory projectId="p" workItemId="w" filename="r.html" isHtml token="t" onClose={() => {}} />)
    await userEvent.click(await screen.findByRole('button', { name: /v2(?!\d)/ }))
    expect(await screen.findByTitle('Version 2 with changes')).toBeInTheDocument()
  })
  it('does not offer Show changes for a non-text file', async () => {
    render(<WorkItemDocumentHistory projectId="p" workItemId="w" filename="data.bin" isHtml={false} token="t" onClose={() => {}} />)
    await screen.findByRole('button', { name: /v2(?!\d)/ })
    expect(screen.queryByRole('checkbox', { name: 'Show changes' })).not.toBeInTheDocument()
  })
})
