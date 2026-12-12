import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { RestoreResult, VersionSummary } from '@/lib/document-versions-api'

const v = (number: number, extra: Partial<VersionSummary> = {}): VersionSummary => ({
  number, author: { label: 'A' }, source: 'web',
  createdAt: new Date(Date.UTC(2026, 11, 1, 12, number * 30)).toISOString(), ...extra,
})

const nine = Array.from({ length: 9 }, (_, i) => v(9 - i))

function setup(opts: { canRestore?: boolean; run?: (n: number, base: string) => Promise<RestoreResult> } = {}) {
  const onDone = vi.fn()
  const run = opts.run ?? vi.fn(async () => ({ version: v(10, { source: 'restore', restoredFrom: 3 }), alreadyCurrent: false }))
  render(
    <VersionHistoryPanel
      listVersions={async () => ({ versions: nine })}
      readVersion={async (n) => ({ version: v(n), content: `text ${n}` })}
      renderVersion={(r) => <article>{r.content}</article>}
      onClose={() => {}}
      restore={opts.canRestore === false ? undefined : { currentHash: 'hash9', run, onDone }}
    >
      <div>current</div>
    </VersionHistoryPanel>,
  )
  return { run, onDone }
}

describe('restoring a version', () => {
  it('asks for confirmation, then restores against the held hash and reloads', async () => {
    const { run, onDone } = setup()
    await userEvent.click(await screen.findByRole('button', { name: 'Restore version 3' }))

    expect(await screen.findByText('Restore version 3?')).toBeInTheDocument()
    expect(screen.getByText('It becomes version 10. Versions 4–9 stay in history.')).toBeInTheDocument()
    expect(run).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(run).toHaveBeenCalledWith(3, 'hash9')
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  it('Cancel restores nothing', async () => {
    const { run } = setup()
    await userEvent.click(await screen.findByRole('button', { name: 'Restore version 3' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(run).not.toHaveBeenCalled()
  })

  it('shows no Restore to someone who may not edit', async () => {
    setup({ canRestore: false })
    await screen.findByRole('button', { name: 'View version 3' })
    expect(screen.queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument()
  })

  it('offers no Restore on the current version', async () => {
    setup()
    await screen.findByRole('button', { name: 'View version 9' })
    expect(screen.queryByRole('button', { name: 'Restore version 9' })).not.toBeInTheDocument()
  })

  it('a 409 shows the conflict prompt and reloads without claiming success', async () => {
    const { onDone } = setup({ run: vi.fn().mockRejectedValue({ status: 409, detail: 'changed' }) })
    await userEvent.click(await screen.findByRole('button', { name: 'Restore version 3' }))
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))

    expect(await screen.findByText('This document changed')).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('says so when the content is already current', async () => {
    setup({ run: vi.fn(async () => ({ version: null, alreadyCurrent: true })) })
    await userEvent.click(await screen.findByRole('button', { name: 'Restore version 3' }))
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(await screen.findByText(/same as the current document/)).toBeInTheDocument()
  })

  it('labels a restored version "Restored from version 3"', async () => {
    render(
      <VersionHistoryPanel
        listVersions={async () => ({ versions: [v(10, { source: 'restore', restoredFrom: 3 }), v(9)] })}
        readVersion={async (n) => ({ version: v(n), content: '' })}
        renderVersion={() => null}
        onClose={() => {}}
      ><div /></VersionHistoryPanel>,
    )
    expect(await screen.findByText('Restored from version 3')).toBeInTheDocument()
  })

  it('labels an agent restore (source agent) "Restored from version 3" too', async () => {
    render(
      <VersionHistoryPanel
        listVersions={async () => ({ versions: [v(10, { source: 'agent', restoredFrom: 3 }), v(9)] })}
        readVersion={async (n) => ({ version: v(n), content: '' })}
        renderVersion={() => null}
        onClose={() => {}}
      ><div /></VersionHistoryPanel>,
    )
    expect(await screen.findByText('Restored from version 3')).toBeInTheDocument()
  })
})
