import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionSummary } from '@/lib/document-versions-api'

const v = (number: number, minutes: number, extra: Partial<VersionSummary> = {}): VersionSummary => ({
  number, author: { label: 'A' }, source: 'web', createdAt: new Date(Date.UTC(2026, 11, 1, 12, minutes)).toISOString(), ...extra,
})

type Read = (n: number) => Promise<{ version: VersionSummary; content: string }>

function panel(readVersion: Read, versions = [v(8, 50), v(7, 20), v(6, 0)]) {
  return (
    <VersionHistoryPanel documentName="prd.md"
      listVersions={async () => ({ versions })}
      readVersion={readVersion}
      renderVersion={(r) => <article data-testid="old-version">{r.content}</article>}
      restore={{ currentHash: 'h', run: vi.fn(), onDone: vi.fn() }}
      onClose={() => {}}
    />
  )
}

const row = (n: number) => screen.findByRole('button', { name: new RegExp(`v${n}(?!\\d)`) })
/** The items of a version's ⋮ menu, with the menu closed again afterwards. */
async function menuItems(n: number): Promise<string[]> {
  await userEvent.click(await screen.findByRole('button', { name: `More actions for version ${n}` }))
  const names = (await screen.findAllByRole('menuitem')).map((i) => i.textContent ?? '')
  await userEvent.keyboard('{Escape}')
  return names
}
const unavailable = { status: 503, detail: 'This document’s content is temporarily unavailable' }

describe('VersionHistoryPanel unreadable versions (TP-142)', () => {
  it('offers no Restore in the menu or the top bar while the read fails, and brings it back after a successful Retry', async () => {
    let failing = true
    render(panel(async (n) => {
      if (n === 7 && failing) throw unavailable
      return { version: v(n, 20), content: n === 7 ? 'recovered' : `text ${n}` }
    }))
    expect(await menuItems(7)).toContain('Restore this version')
    await userEvent.click(await row(7))
    expect(await screen.findByText(/temporarily unavailable/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore this version' })).not.toBeInTheDocument()
    expect(await menuItems(7)).not.toContain('Restore this version')
    expect(await menuItems(6)).toContain('Restore this version')
    expect(await menuItems(7)).toContain('Compare with current')

    failing = false
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('old-version')).toHaveTextContent('recovered')
    expect(screen.getByRole('button', { name: 'Restore this version' })).toBeInTheDocument()
    expect(await menuItems(7)).toContain('Restore this version')
  })

  it('offers no menu on a version with an unavailableReason, shows why, and does not select it', async () => {
    const read = vi.fn(async (n: number) => ({ version: v(n, 0), content: `text ${n}` }))
    render(panel(read, [v(8, 50), v(7, 20, { unavailableReason: 'This version deleted the document' }), v(6, 0)]))
    expect(await menuItems(6)).toContain('Restore this version')
    expect(screen.queryByRole('button', { name: 'More actions for version 7' })).not.toBeInTheDocument()
    expect(screen.getByText('This version deleted the document')).toBeInTheDocument()
    await userEvent.click(await row(7))
    expect(read).not.toHaveBeenCalledWith(7)
  })

  it('keeps Restore on v6 after switching from the failed v7', async () => {
    render(panel(async (n) => {
      if (n === 7) throw unavailable
      return { version: v(n, 0), content: n === 6 ? 'six' : `text ${n}` }
    }))
    await userEvent.click(await row(7))
    expect(await screen.findByText(/temporarily unavailable/)).toBeInTheDocument()

    await userEvent.click(await row(6))
    expect(await screen.findByTestId('old-version')).toHaveTextContent('six')
    expect(screen.getByRole('button', { name: 'Restore this version' })).toBeInTheDocument()
    expect(await menuItems(7)).not.toContain('Restore this version')
  })

  it('does not flash Restore back while a Retry is loading', async () => {
    let resolve!: (r: { version: VersionSummary; content: string }) => void
    let tries = 0
    render(panel(async (n) => {
      if (n !== 7) return { version: v(n, 0), content: `text ${n}` }
      if (++tries === 1) throw unavailable
      return new Promise((r) => { resolve = r })
    }))
    await userEvent.click(await row(7))
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByLabelText('Loading version')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore this version' })).not.toBeInTheDocument()
    expect(await menuItems(7)).not.toContain('Restore this version')
    resolve({ version: v(7, 20), content: 'ok' })
    expect(await screen.findByTestId('old-version')).toHaveTextContent('ok')
    expect(screen.getByRole('button', { name: 'Restore this version' })).toBeInTheDocument()
  })

  it('offers Restore on v7 of another document after v7 of the first failed', async () => {
    const failing: Read = async (n) => { if (n === 7) throw unavailable; return { version: v(n, 0), content: '' } }
    const { rerender } = render(panel(failing))
    await userEvent.click(await row(7))
    expect(await screen.findByText(/temporarily unavailable/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore this version' })).not.toBeInTheDocument()

    rerender(panel(async (n) => ({ version: v(n, 0), content: `text ${n}` }), [v(8, 50), v(7, 20), v(6, 0)]))
    expect(await menuItems(7)).toContain('Restore this version')
  })
})
