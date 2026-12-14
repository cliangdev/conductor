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
    <VersionHistoryPanel documentName="prd.md"
      listVersions={async () => ({ versions: nine })}
      readVersion={async (n) => ({ version: v(n), content: `text ${n}` })}
      renderVersion={(r) => <article>{r.content}</article>}
      onClose={() => {}}
      restore={opts.canRestore === false ? undefined : { currentHash: 'hash9', run, onDone }}
    />,
  )
  return { run, onDone }
}

/** Opens a version's ⋮ menu and returns the names of its items. */
async function openMenu(n: number): Promise<string[]> {
  await userEvent.click(await screen.findByRole('button', { name: `More actions for version ${n}` }))
  return (await screen.findAllByRole('menuitem')).map((i) => i.textContent ?? '')
}
async function restoreFromMenu(n: number) {
  await openMenu(n)
  await userEvent.click(screen.getByRole('menuitem', { name: 'Restore this version' }))
}

describe('restoring a version', () => {
  it('asks for confirmation, then restores against the held hash and reloads', async () => {
    const { run, onDone } = setup()
    await restoreFromMenu(3)

    expect(await screen.findByText('Restore version 3?')).toBeInTheDocument()
    expect(screen.getByText('It becomes version 10. Versions 4–9 stay in history.')).toBeInTheDocument()
    expect(run).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(run).toHaveBeenCalledWith(3, 'hash9')
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  it('Cancel restores nothing', async () => {
    const { run } = setup()
    await restoreFromMenu(3)
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(run).not.toHaveBeenCalled()
  })

  it('shows no Restore to someone who may not edit', async () => {
    setup({ canRestore: false })
    expect(await openMenu(3)).not.toContain('Restore this version')
    await userEvent.keyboard('{Escape}')
    await userEvent.click(await screen.findByRole('button', { name: /v3(?!\d)/ }))
    expect(screen.queryByRole('button', { name: /Restore/ })).not.toBeInTheDocument()
  })

  it('offers no Restore on the current version', async () => {
    setup()
    // Nothing to offer on the current version, so it has no menu (and no Restore button).
    await screen.findByText('Current version')
    expect(screen.queryByRole('button', { name: 'More actions for version 9' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore this version' })).not.toBeInTheDocument()
    expect(screen.getByText('Current version')).toBeInTheDocument()
  })

  it('a 409 shows the conflict prompt and reloads without claiming success', async () => {
    const { onDone } = setup({ run: vi.fn().mockRejectedValue({ status: 409, detail: 'changed' }) })
    await restoreFromMenu(3)
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))

    expect(await screen.findByText('This document changed')).toBeInTheDocument()
    expect(onDone).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }))
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('says so when the content is already current', async () => {
    setup({ run: vi.fn(async () => ({ version: null, alreadyCurrent: true })) })
    await restoreFromMenu(3)
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(await screen.findByText(/same as the current document/)).toBeInTheDocument()
  })

  it('labels a restored version "Restored from version 3"', async () => {
    render(
      <VersionHistoryPanel documentName="prd.md"
        listVersions={async () => ({ versions: [v(10, { source: 'restore', restoredFrom: 3 }), v(9)] })}
        readVersion={async (n) => ({ version: v(n), content: '' })}
        renderVersion={() => null}
        onClose={() => {}}
      />,
    )
    expect(await screen.findByText('Restored from version 3')).toBeInTheDocument()
  })

  it('labels an agent restore (source agent) "Restored from version 3" too', async () => {
    render(
      <VersionHistoryPanel documentName="prd.md"
        listVersions={async () => ({ versions: [v(10, { source: 'agent', restoredFrom: 3 }), v(9)] })}
        readVersion={async (n) => ({ version: v(n), content: '' })}
        renderVersion={() => null}
        onClose={() => {}}
      />,
    )
    expect(await screen.findByText('Restored from version 3')).toBeInTheDocument()
  })
})

describe('Restore this version in the top bar', () => {
  it('restores the version on screen after confirming', async () => {
    const { run } = setup()
    await userEvent.click(await screen.findByRole('button', { name: /v3(?!\d)/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Restore this version' }))
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    expect(run).toHaveBeenCalledWith(3, 'hash9')
  })

  it('goes back to the current version once the restore has landed', async () => {
    const { onDone } = setup()
    await userEvent.click(await screen.findByRole('button', { name: /v3(?!\d)/ }))
    await userEvent.click(await screen.findByRole('button', { name: 'Restore this version' }))
    await userEvent.click(screen.getByRole('button', { name: 'Restore' }))
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(await screen.findByText('Current version')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore this version' })).not.toBeInTheDocument()
  })
})
