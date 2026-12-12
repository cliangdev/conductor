import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionSummary } from '@/lib/document-versions-api'

vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const v = (number: number): VersionSummary => ({
  number, sizeBytes: 10, author: { label: `Author ${number}` }, source: 'web', createdAt: '2026-12-01T12:00:00Z',
})

describe('VersionHistoryPanel compare', () => {
  it('Compare on a version opens it against current, and Back to current returns', async () => {
    const read = vi.fn(async (n: number) => ({ version: v(n), content: `text ${n}` }))
    render(
      <VersionHistoryPanel listVersions={async () => ({ versions: [v(8), v(7)] })} readVersion={read}
        renderVersion={() => null} onClose={() => {}} contentType="text/markdown">
        <div data-testid="current" />
      </VersionHistoryPanel>,
    )
    expect(screen.queryByRole('button', { name: 'Compare version 8 with current' })).not.toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Compare version 7 with current' }))
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument()
    expect(read).toHaveBeenCalledWith(7)
    expect(read).toHaveBeenCalledWith(8)
    await userEvent.click(screen.getByRole('button', { name: 'Back to current' }))
    expect(screen.getByTestId('current')).toBeInTheDocument()
  })
})
