import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionContent, VersionPage, VersionSummary } from '@/lib/document-versions-api'

const v = (number: number, minutes: number): VersionSummary => ({
  number, author: { label: 'A' }, source: 'agent', createdAt: new Date(Date.UTC(2026, 11, 1, 12, minutes)).toISOString(),
})
const row = (n: number) => screen.findByRole('button', { name: new RegExp(`v${n}(?!\\d)`) })

describe('previous version across a page boundary', () => {
  it('loads the next page and names the nearest older LISTED version, never the hidden gap number', async () => {
    // Page 1 ends at v10; v9 is hidden (empty); page 2 starts at v8.
    const listVersions = vi.fn(async (cursor: string | null): Promise<VersionPage> => (cursor
      ? { versions: [v(8, 20), v(7, 10)] }
      : { versions: [v(12, 50), v(11, 40), v(10, 30)], nextCursor: 'p2' }))
    const readVersion = vi.fn(async (n: number) => ({ version: v(n, 0), content: `text ${n}` }))
    render(
      <VersionHistoryPanel documentName="prd.md" listVersions={listVersions} readVersion={readVersion}
        renderVersion={(r) => <article data-testid="doc">{r.content}</article>}
        renderChanges={(prev, cur) => <article data-testid="doc">{prev?.content ?? 'none'}{' to '}{cur.content}</article>}
        onClose={() => {}} />,
    )
    await userEvent.click(await row(10))
    expect(await screen.findByText(/^v10 · Changes since /)).toBeInTheDocument()
    expect(screen.queryByText(/v9/)).not.toBeInTheDocument()
    expect(listVersions).toHaveBeenCalledWith('p2')
    expect(readVersion).not.toHaveBeenCalledWith(9)
    expect(await screen.findByTestId('doc')).toHaveTextContent('text 8 to text 10')
  })

  it('says First version only when no page remains', async () => {
    const listVersions = vi.fn(async (cursor: string | null): Promise<VersionPage> => (cursor
      ? { versions: [] } : { versions: [v(3, 20), v(2, 10)], nextCursor: 'p2' }))
    render(
      <VersionHistoryPanel documentName="prd.md" listVersions={listVersions} readVersion={async (n) => ({ version: v(n, 0), content: `t${n}` })}
        renderVersion={(r) => <article>{r.content}</article>} onClose={() => {}} />,
    )
    await userEvent.click(await row(2))
    expect(await screen.findByText('v2 · First version')).toBeInTheDocument()
    expect(screen.queryByText(/since/)).not.toBeInTheDocument()
  })
})

describe('when the next page cannot supply the previous version', () => {
  const failing = (next: (cursor: string | null) => Promise<VersionPage>) => {
    const listVersions = vi.fn(next)
    render(
      <VersionHistoryPanel documentName="prd.md" listVersions={listVersions} readVersion={async (n) => ({ version: v(n, 0), content: `t${n}` })}
        renderVersion={(r) => <article data-testid="doc">{r.content}</article>}
        renderChanges={(prev, cur) => <article data-testid="doc">{prev ? 'diff ' : 'added '}{cur.content}</article>}
        onClose={() => {}} />,
    )
    return listVersions
  }
  const page1 = { versions: [v(3, 20), v(2, 10)], nextCursor: 'p2' }

  it('says it could not load earlier versions after a failed page, without retrying in a loop', async () => {
    const list = failing(async (c) => { if (c) throw new Error('boom'); return page1 })
    await userEvent.click(await row(2))
    expect(await screen.findAllByText(/Couldn.t load earlier versions/)).toHaveLength(2) // strip and body
    await new Promise((r) => setTimeout(r, 100))
    expect(list.mock.calls.filter(([c]) => c === 'p2')).toHaveLength(1)
    expect(screen.queryByText(/First version/)).not.toBeInTheDocument()
    // Plain version, not the whole document marked as added; Source is off.
    expect(screen.getByTestId('doc')).toHaveTextContent('t2')
    expect(screen.getByTestId('doc')).not.toHaveTextContent('added')
    await userEvent.click(screen.getByRole('button', { name: 'View' }))
    expect(await screen.findByRole('menuitemradio', { name: 'Source' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('treats an empty page with an unchanged cursor as a failed load, not a loop', async () => {
    const list = failing(async (c) => (c ? { versions: [], nextCursor: 'p2' } : page1))
    await userEvent.click(await row(2))
    expect(await screen.findAllByText(/Couldn.t load earlier versions/)).toHaveLength(2)
    await new Promise((r) => setTimeout(r, 100))
    expect(list.mock.calls.filter(([c]) => c === 'p2')).toHaveLength(1)
  })

  it('offers Retry in the strip, which asks for the page again', async () => {
    let fail = true
    const list = failing(async (c) => {
      if (!c) return page1
      if (fail) throw new Error('boom')
      return { versions: [v(1, 0)] }
    })
    await userEvent.click(await row(2))
    await screen.findAllByText(/Couldn.t load earlier versions/)
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(/^v2 · Changes since /)).toBeInTheDocument()
    expect(list.mock.calls.filter(([c]) => c === 'p2')).toHaveLength(2)
  })
})

describe('keeping the old version on screen while the next loads', () => {
  type Read = (n: number) => Promise<VersionContent>
  const setup = (readVersion: Read) => render(
    <VersionHistoryPanel documentName="prd.md"
      listVersions={async () => ({ versions: [v(8, 50), v(7, 20), v(6, 0)] })}
      readVersion={readVersion}
      renderVersion={(r) => <article data-testid="doc">{r.content}</article>}
      onClose={() => {}} />,
  )

  it('shows the skeleton on the very first open', async () => {
    setup(() => new Promise(() => {}))
    expect(await screen.findByLabelText('Loading version')).toBeInTheDocument()
  })

  it('keeps the shown version dimmed and busy with a Loading status, then swaps on resolve', async () => {
    let release!: (r: VersionContent) => void
    setup(async (n) => (n === 7 ? new Promise((r) => { release = r }) : { version: v(n, 0), content: `text ${n}` }))
    expect(await screen.findByTestId('doc')).toHaveTextContent('text 8')
    await userEvent.click(await row(7))

    const stale = await screen.findByTestId('stale-version')
    expect(stale).toHaveTextContent('text 8')
    expect(stale).toHaveClass('opacity-60')
    expect(stale.parentElement).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByRole('status')).toHaveTextContent('Loading v7…')
    expect(screen.queryByLabelText('Loading version')).not.toBeInTheDocument()
    // The top bar keeps naming the document.
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('prd.md')

    release({ version: v(7, 20), content: 'text 7' })
    await waitFor(() => expect(screen.getByTestId('doc')).toHaveTextContent('text 7'))
    expect(screen.queryByTestId('stale-version')).not.toBeInTheDocument()
    expect(screen.queryByText(/Loading v7/)).not.toBeInTheDocument()
  })

  it('replaces the content with the error state when the read fails', async () => {
    setup(async (n) => {
      if (n === 7) throw { detail: 'content unavailable' }
      return { version: v(n, 0), content: `text ${n}` }
    })
    expect(await screen.findByTestId('doc')).toHaveTextContent('text 8')
    await userEvent.click(await row(7))
    expect(await screen.findByText('content unavailable')).toBeInTheDocument()
    expect(screen.queryByTestId('stale-version')).not.toBeInTheDocument()
    expect(screen.queryByTestId('doc')).not.toBeInTheDocument()
  })

  it('hides Restore while the selected version loads behind the dimmed one, then shows it', async () => {
    let release!: (r: VersionContent) => void
    render(
      <VersionHistoryPanel documentName="prd.md"
        listVersions={async () => ({ versions: [v(8, 50), v(7, 20), v(6, 0)] })}
        readVersion={async (n) => (n === 7 ? new Promise((r) => { release = r }) : { version: v(n, 0), content: `text ${n}` })}
        renderVersion={(r) => <article data-testid="doc">{r.content}</article>}
        restore={{ currentHash: 'h', run: vi.fn(), onDone: vi.fn() }}
        onClose={() => {}} />,
    )
    await screen.findByTestId('doc')
    await userEvent.click(await row(7))
    await screen.findByTestId('stale-version')
    expect(screen.queryByRole('button', { name: 'Restore this version' })).not.toBeInTheDocument()
    release({ version: v(7, 20), content: 'text 7' })
    expect(await screen.findByRole('button', { name: 'Restore this version' })).toBeInTheDocument()
  })
})
