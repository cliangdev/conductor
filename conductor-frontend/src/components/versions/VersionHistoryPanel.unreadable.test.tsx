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

  it('keeps Restore on v6 after switching from the failed v7, and keeps v7 without Restore after Back to current', async () => {
    const read = vi.fn()
      .mockRejectedValueOnce({ status: 503, detail: 'temporarily unavailable' })
      .mockResolvedValueOnce({ version: v(6, 0), content: 'six' })
    setup(read)
    await userEvent.click(await screen.findByRole('button', { name: 'View version 7' }))
    expect(await screen.findByText(/temporarily unavailable/)).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'View version 6' }))
    expect(await screen.findByTestId('old-version')).toHaveTextContent('six')
    expect(screen.getAllByRole('button', { name: 'Restore version 6' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Restore version 7' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Back to current' }))
    expect(screen.getByTestId('current')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Restore version 6' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore version 7' })).not.toBeInTheDocument()
  })

  it('does not flash Restore back while a Retry is loading', async () => {
    let resolve!: (r: { version: VersionSummary; content: string }) => void
    const read = vi.fn()
      .mockRejectedValueOnce({ status: 503, detail: 'temporarily unavailable' })
      .mockReturnValueOnce(new Promise((r) => { resolve = r }))
    setup(read)
    await userEvent.click(await screen.findByRole('button', { name: 'View version 7' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByLabelText('Loading version')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore version 7' })).not.toBeInTheDocument()
    resolve({ version: v(7, 20), content: 'ok' })
    expect(await screen.findByTestId('old-version')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Restore version 7' }).length).toBeGreaterThan(0)
  })

  it('offers Restore on v7 of another document after v7 of the first failed', async () => {
    const panel = (list: () => Promise<{ versions: VersionSummary[] }>) => (
      <VersionHistoryPanel
        listVersions={list}
        readVersion={vi.fn().mockRejectedValue({ status: 503, detail: 'temporarily unavailable' })}
        renderVersion={(r) => <article>{r.content}</article>}
        restore={{ currentHash: 'h', run: vi.fn(), onDone: vi.fn() }}
        onClose={() => {}}
      >
        <div>current</div>
      </VersionHistoryPanel>
    )
    const { rerender } = render(panel(async () => ({ versions: [v(8, 50), v(7, 20), v(6, 0)] })))
    await userEvent.click(await screen.findByRole('button', { name: 'View version 7' }))
    expect(await screen.findByText(/temporarily unavailable/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore version 7' })).not.toBeInTheDocument()

    rerender(panel(async () => ({ versions: [v(8, 50), v(7, 20), v(6, 0)] })))
    expect(await screen.findAllByRole('button', { name: 'Restore version 7' })).not.toHaveLength(0)
  })
})
