import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionContent, VersionPage, VersionSummary } from '@/lib/document-versions-api'

const v = (number: number, minutes: number): VersionSummary => ({
  number, author: { label: 'A' }, source: 'agent', createdAt: new Date(Date.UTC(2026, 11, 1, 12, minutes)).toISOString(),
})
const row = (n: number) => screen.findByRole('button', { name: new RegExp(`^v${n} ·`) })

describe('previous version across a page boundary', () => {
  it('loads the next page and names the nearest older LISTED version, never the hidden gap number', async () => {
    // Page 1 ends at v10; v9 is hidden (empty); page 2 starts at v8.
    const listVersions = vi.fn(async (cursor: string | null): Promise<VersionPage> => (cursor
      ? { versions: [v(8, 20), v(7, 10)] }
      : { versions: [v(12, 50), v(11, 40), v(10, 30)], nextCursor: 'p2' }))
    const readVersion = vi.fn(async (n: number) => ({ version: v(n, 0), content: `text ${n}` }))
    render(
      <VersionHistoryPanel listVersions={listVersions} readVersion={readVersion}
        renderVersion={(r) => <article data-testid="doc">{r.content}</article>}
        renderChanges={(prev, cur) => <article data-testid="doc">{prev?.content ?? 'none'}{' to '}{cur.content}</article>}
        onClose={() => {}} />,
    )
    await userEvent.click(await row(10))
    expect(await screen.findByText('Changes from v8')).toBeInTheDocument()
    expect(screen.queryByText(/v9/)).not.toBeInTheDocument()
    expect(listVersions).toHaveBeenCalledWith('p2')
    expect(readVersion).not.toHaveBeenCalledWith(9)
    expect(await screen.findByTestId('doc')).toHaveTextContent('text 8 to text 10')
  })

  it('says First version only when no page remains', async () => {
    const listVersions = vi.fn(async (cursor: string | null): Promise<VersionPage> => (cursor
      ? { versions: [] } : { versions: [v(3, 20), v(2, 10)], nextCursor: 'p2' }))
    render(
      <VersionHistoryPanel listVersions={listVersions} readVersion={async (n) => ({ version: v(n, 0), content: `t${n}` })}
        renderVersion={(r) => <article>{r.content}</article>} onClose={() => {}} />,
    )
    await userEvent.click(await row(2))
    expect(await screen.findByText('First version')).toBeInTheDocument()
    expect(screen.queryByText(/Changes from/)).not.toBeInTheDocument()
  })
})

describe('keeping the old version on screen while the next loads', () => {
  type Read = (n: number) => Promise<VersionContent>
  const setup = (readVersion: Read) => render(
    <VersionHistoryPanel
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
    // The top bar describes the selected version, not the dimmed one.
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^v7 /)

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
})
