import { useEffect } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'

vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const ver = (number: number): VersionSummary => ({
  number, author: { userId: 'a', label: 'Ana' }, source: 'web', createdAt: new Date(2026, 11, 12, 9 + number).toISOString(),
})
const LIST = [ver(2), ver(1)]
const read = async (n: number): Promise<VersionContent> => ({ version: LIST.find((x) => x.number === n)!, content: `body ${n}` })

function Probe({ count, active, onCount }: { count: number; active?: number; onCount: (n: number) => void }) {
  useEffect(() => onCount(count), [count, onCount])
  return <div data-testid="changes">{`active:${active ?? '-'}`}</div>
}

function setup(count: number) {
  return render(
    <VersionHistoryPanel documentName="prd.md" listVersions={async () => ({ versions: LIST })} readVersion={read} onClose={() => {}}
      contentType="text/markdown" renderVersion={(r) => <div>{r.content}</div>}
      renderChanges={(_p, _c, ctl) => <Probe count={count} active={ctl.activeChange} onCount={ctl.onCount} />} />,
  )
}
const view = async (n: number) => userEvent.click(await screen.findByRole('button', { name: new RegExp(`v${n}(?!\\d)`) }))

beforeEach(() => window.localStorage.clear())

describe('changes strip', () => {
  it('shows the count with singular and plural', async () => {
    setup(1)
    await view(2)
    expect(await screen.findByText(/^v2 · 1 edit since /)).toBeInTheDocument()
  })

  it('steps with the arrows and wraps at both ends', async () => {
    setup(2)
    await view(2)
    await screen.findByText(/^v2 · 2 edits since /)
    const next = screen.getByRole('button', { name: 'Next change' })
    const prev = screen.getByRole('button', { name: 'Previous change' })
    await userEvent.click(next); expect(screen.getByTestId('changes')).toHaveTextContent('active:0')
    await userEvent.click(next); expect(screen.getByTestId('changes')).toHaveTextContent('active:1')
    await userEvent.click(next); expect(screen.getByTestId('changes')).toHaveTextContent('active:0')
    await userEvent.click(prev); expect(screen.getByTestId('changes')).toHaveTextContent('active:1')
  })

  it('reads "No changes since" and disables the arrows at zero', async () => {
    setup(0)
    await view(2)
    expect(await screen.findByText(/^v2 · No changes since /)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next change' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Previous change' })).toBeDisabled()
  })

  it('hides the count and arrows when the renderer skipped (-1)', async () => {
    setup(-1)
    await view(2)
    await screen.findByText(/^v2 · Changes since /)
    expect(screen.queryByText(/\d+ edits?\b/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Next change' })).not.toBeInTheDocument()
  })

  it('says First version on the oldest version, with no "since" text', async () => {
    setup(0)
    await view(1)
    await screen.findByTestId('changes')
    expect(screen.queryByText(/since/)).not.toBeInTheDocument()
    expect(screen.getByText('v1 · First version')).toBeInTheDocument()
  })
})

describe('version reads are cached', () => {
  it('reads each version once while stepping back and forth with Show changes on', async () => {
    const list = [ver(3), ver(2), ver(1)]
    const reads: number[] = []
    const counting = async (n: number): Promise<VersionContent> => { reads.push(n); return { version: list.find((x) => x.number === n)!, content: `body ${n}` } }
    render(
      <VersionHistoryPanel documentName="prd.md" listVersions={async () => ({ versions: list })} readVersion={counting} onClose={() => {}}
        contentType="text/markdown" renderVersion={(r) => <div>{r.content}</div>}
        renderChanges={(_p, c, ctl) => <Probe count={1} active={ctl.activeChange} onCount={ctl.onCount} key={c.version.number} />} />,
    )
    await screen.findByText(/^v3 · 1 edit since /)
    await userEvent.click(await screen.findByRole('button', { name: /v2(?!\d)/ }))
    await screen.findByText(/^v2 · 1 edit since /)
    await userEvent.click(await screen.findByRole('button', { name: /v3(?!\d)/ }))
    await screen.findByText(/^v3 · 1 edit since /)
    await userEvent.click(await screen.findByRole('button', { name: /v2(?!\d)/ }))
    await screen.findByText(/^v2 · 1 edit since /)
    expect([...reads].sort()).toEqual([1, 2, 3])
  })
})

describe('read cache bounds and menu', () => {
  const daily = (n: number): VersionSummary => ({
    number: n, author: { userId: 'a', label: 'Ana' }, source: 'web', createdAt: new Date(2026, 0, n + 1, 9).toISOString(),
  })

  it('forgets the oldest settled reads past a cap, and keeps recent ones', { timeout: 30000 }, async () => {
    const list = Array.from({ length: 30 }, (_, i) => daily(30 - i))
    const reads: number[] = []
    const counting = async (n: number): Promise<VersionContent> => { reads.push(n); return { version: list.find((x) => x.number === n)!, content: `body ${n}` } }
    render(
      <VersionHistoryPanel documentName="prd.md" listVersions={async () => ({ versions: list })} readVersion={counting} onClose={() => {}}
        contentType="text/markdown" renderVersion={(r) => <div data-testid="plain">{r.content}</div>} />,
    )
    await screen.findByText('body 30')
    for (let n = 29; n >= 1; n--) {
      await userEvent.click(await screen.findByRole('button', { name: new RegExp(`v${n}(?!\\d)`) }))
      await screen.findByText(`body ${n}`)
    }
    const before = reads.length
    await userEvent.click(screen.getByRole('button', { name: /v2(?!\d)/ }))
    await screen.findByText('body 2')
    expect(reads.length).toBe(before) // recent: cached
    await userEvent.click(screen.getByRole('button', { name: /v29(?!\d)/ }))
    await screen.findByText('body 29')
    expect(reads.length).toBe(before + 1) // old: read again
  })

  it('offers no menu on the only version, which has nothing to compare or restore', async () => {
    render(
      <VersionHistoryPanel documentName="prd.md" listVersions={async () => ({ versions: [ver(1)] })} readVersion={read} onClose={() => {}}
        contentType="text/markdown" renderVersion={(r) => <div>{r.content}</div>} restore={{ currentHash: 'x', run: vi.fn(), onDone: vi.fn() }} />,
    )
    await screen.findByText('v1 · First version')
    expect(screen.queryByRole('button', { name: 'More actions for version 1' })).not.toBeInTheDocument()
  })

  it('keeps the previous version of the one on screen when other reads settle late', { timeout: 30000 }, async () => {
    const list = Array.from({ length: 30 }, (_, i) => daily(30 - i))
    const held = new Set<number>()
    const release: Array<() => void> = []
    const gated = (n: number): Promise<VersionContent> => {
      const out = { version: list.find((x) => x.number === n)!, content: `body ${n}` }
      if (!held.has(n)) return Promise.resolve(out)
      return new Promise((resolve) => release.push(() => resolve(out)))
    }
    render(
      <VersionHistoryPanel documentName="prd.md" listVersions={async () => ({ versions: list })} readVersion={gated} onClose={() => {}}
        contentType="text/markdown" renderVersion={(r) => <div>{r.content}</div>}
        renderChanges={(_p, c, ctl) => <Probe count={1} active={ctl.activeChange} onCount={ctl.onCount} key={c.version.number} />} />,
    )
    const open = async (n: number) => userEvent.click(await screen.findByRole('button', { name: new RegExp(`v${n}(?!\\d)`) }))
    await screen.findByTestId('changes')
    await open(10)
    await screen.findByText(/^v10 · 1 edit since /)
    for (let n = 28; n >= 12; n--) { await open(n); await screen.findByText(new RegExp(`^v${n} · 1 edit since `)) }
    // Three versions whose reads (and their previous versions') are still in flight when the reader goes back to v10.
    for (const n of [2, 3, 4, 5, 6, 7, 8]) held.add(n)
    for (const n of [7, 5, 3]) await open(n)
    await open(10)
    await screen.findByText(/^v10 · 1 edit since /)
    release.forEach((r) => r())
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByLabelText('Loading changes')).not.toBeInTheDocument()
    expect(screen.getByTestId('changes')).toBeInTheDocument()
  })
})
