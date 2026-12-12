import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionSummary } from '@/lib/document-versions-api'

const v = (number: number, minutes: number, extra: Partial<VersionSummary> = {}): VersionSummary => ({
  number, author: { label: 'A' }, source: 'web', createdAt: new Date(Date.UTC(2026, 11, 1, 12, minutes)).toISOString(), ...extra,
})

function setup(readVersion: (n: number) => Promise<{ version: VersionSummary; content: string }>, versions = [v(8, 50), v(7, 20), v(6, 0)]) {
  render(
    <VersionHistoryPanel
      listVersions={async () => ({ versions })}
      readVersion={readVersion}
      renderVersion={(r) => <article data-testid="old-version">{r.content}</article>}
      restore={{ currentHash: 'h', run: vi.fn(), onDone: vi.fn() }}
      onClose={() => {}}
    >
      <div data-testid="current">current</div>
    </VersionHistoryPanel>,
  )
}

describe('VersionHistoryPanel unreadable versions (TP-142)', () => {
  it('offers no Restore in the list or the version view while the read fails, and brings it back after a successful Retry', async () => {
    const read = vi.fn()
      .mockRejectedValueOnce({ status: 503, detail: 'This document’s content is temporarily unavailable' })
      .mockResolvedValueOnce({ version: v(7, 20), content: 'recovered' })
    setup(read)
    expect(await screen.findByRole('button', { name: 'Restore version 7' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'View version 7' }))
    expect(await screen.findByText(/temporarily unavailable/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore version 7' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Restore version 6' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Compare version 7 with current' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('old-version')).toHaveTextContent('recovered')
    expect(screen.getAllByRole('button', { name: 'Restore version 7' }).length).toBeGreaterThan(0)
  })

  it('offers no Restore on a version with an unavailableReason', async () => {
    setup(vi.fn(), [v(8, 50), v(7, 20, { unavailableReason: 'MISSING' }), v(6, 0)])
    expect(await screen.findByRole('button', { name: 'Restore version 6' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore version 7' })).not.toBeInTheDocument()
  })
})
