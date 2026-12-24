import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const restoreVersion = vi.fn()
const nameVersion = vi.fn()
const v = (number: number, hash: string) => ({ number, contentHash: hash, author: { label: 'A' }, source: 'web', createdAt: '2026-12-01T10:00:00Z' })
vi.mock('@/lib/document-versions-api', () => ({
  listWorkItemDocumentVersions: vi.fn(async () => ({ versions: [v(2, 'h2'), v(1, 'h1')] })),
  readWorkItemDocumentVersion: vi.fn(async (_p: string, _w: string, _f: string, n: number) => ({ version: v(n, `h${n}`), content: `body ${n}` })),
  restoreWorkItemDocumentVersion: (...a: unknown[]) => restoreVersion(...a),
  nameWorkItemDocumentVersion: (...a: unknown[]) => nameVersion(...a),
}))
vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div /> }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => true }))
vi.mock('@/components/markdown/MarkdownRenderer', () => ({ MarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div> }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

import { WorkItemDocumentHistory } from './WorkItemDocumentHistory'

const renamed = (current: string) => Object.assign(new Error('renamed'), { status: 409, extensions: { currentFilename: current } })

function setup(onDone = vi.fn()) {
  render(<WorkItemDocumentHistory projectId="p" workItemId="w" documentId="doc-1" filename="notes.md" isHtml={false} token="t"
    onClose={vi.fn()} restore={{ currentHash: 'h2', onDone }} />)
  return onDone
}
const openMenu = async (n: number, item: string) => {
  await userEvent.click(await screen.findByRole('button', { name: `More actions for version ${n}` }))
  await userEvent.click(await screen.findByRole('menuitem', { name: item }))
}

describe('history writes on a renamed document (COND-193)', () => {
  beforeEach(() => { restoreVersion.mockReset(); nameVersion.mockReset() })

  it('restore sends the document id; a rename refreshes the list and says so instead of the "newer version" prompt', async () => {
    restoreVersion.mockRejectedValueOnce(renamed('log.md'))
    const onDone = setup()
    await openMenu(1, 'Restore this version')
    await userEvent.click(await screen.findByRole('button', { name: 'Restore' }))

    await waitFor(() => expect(restoreVersion).toHaveBeenCalled())
    expect(restoreVersion.mock.calls[0][6]).toBe('doc-1')
    expect(await screen.findByText(/notes\.md was renamed to log\.md/)).toBeInTheDocument()
    expect(onDone).toHaveBeenCalled()
    expect(screen.queryByText('This document changed')).not.toBeInTheDocument()
  })

  it('naming a version sends the document id; a rename refreshes the list and says so', async () => {
    nameVersion.mockRejectedValueOnce(renamed('log.md'))
    const onDone = setup()
    await openMenu(1, 'Name version')
    await userEvent.type(await screen.findByRole('textbox'), 'Final')
    await userEvent.click(await screen.findByRole('button', { name: /^Save/ }))

    await waitFor(() => expect(nameVersion).toHaveBeenCalled())
    expect(nameVersion.mock.calls[0][6]).toBe('doc-1')
    expect(await screen.findByText(/notes\.md was renamed to log\.md/)).toBeInTheDocument()
    expect(onDone).toHaveBeenCalled()
  })
})
