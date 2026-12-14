import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'
import { HTML_DOCUMENT_CSP, HTML_FRAME_SANDBOX } from '@/components/markdown/htmlDocument'
import { WorkItemDocumentHistory } from './WorkItemDocumentHistory'

vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const ver = (number: number): VersionSummary => ({
  number, sizeBytes: 60, contentHash: `hash${number}abcdefabcdef`, author: { label: `Author ${number}` }, source: 'web',
  createdAt: '2026-12-01T12:00:00Z',
})
const evil = '<html><body><script>document.cookie; window.parent.document.body.remove()</script><p>old</p></body></html>'

vi.mock('@/lib/document-versions-api', () => ({
  listWorkItemDocumentVersions: vi.fn(async () => ({ versions: [ver(9), ver(3)], nextCursor: null })),
  readWorkItemDocumentVersion: vi.fn(async (_p: string, _w: string, _f: string, n: number): Promise<VersionContent> =>
    ({ version: ver(n), content: n === 3 ? evil : '<p>new</p>' })),
  restoreWorkItemDocumentVersion: vi.fn(),
}))

describe('rendered compare isolation (TP-26)', () => {
  it('puts a compare of HTML versions in one sandboxed frame set up as the viewer sets them up, never in the app DOM', async () => {
    const { container } = render(
      <WorkItemDocumentHistory projectId="p" workItemId="w" filename="page.html" isHtml token="t" onClose={vi.fn()} />,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'More actions for version 3' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Compare with current' }))
    // The pair opens in the same highlighted view: one sandboxed frame, drawn from the diff of the two versions.
    const frames = await screen.findAllByTitle(/Version 9 with changes/)
    expect(frames).toHaveLength(1)
    const frame = frames[0]!
    expect(frame.getAttribute('sandbox')).toBe(HTML_FRAME_SANDBOX)
    expect(frame.getAttribute('sandbox')).not.toMatch(/allow-same-origin/)
    expect(frame.getAttribute('srcdoc')).toContain(HTML_DOCUMENT_CSP)
    // The old side's script is dropped from the diff, so it never reaches the frame either.
    expect(frame.getAttribute('srcdoc')).not.toContain('window.parent.document.body.remove')
    // The script stays inside the frame's srcdoc; no script element reaches the app page.
    expect(container.querySelector('script')).toBeNull()
  })
})
