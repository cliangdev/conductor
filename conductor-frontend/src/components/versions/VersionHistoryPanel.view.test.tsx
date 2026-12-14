import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionSummary } from '@/lib/document-versions-api'

const v = (number: number, minutes: number, label: string): VersionSummary => ({
  number, author: { label }, source: 'agent', createdAt: new Date(Date.UTC(2026, 11, 1, 12, minutes)).toISOString(),
})

function setup(readVersion = vi.fn(async (n: number) => ({ version: v(n, 0, 'A'), content: `old text of ${n}` })), restore = false) {
  render(
    <VersionHistoryPanel documentName="prd.md"
      listVersions={async () => ({ versions: [v(8, 50, 'A'), v(7, 20, 'B'), v(6, 0, 'C')] })}
      readVersion={readVersion}
      renderVersion={(r) => <article data-testid="old-version">{r.content}</article>}
      restore={restore ? { currentHash: 'h', run: vi.fn(), onDone: vi.fn() } : undefined}
      onClose={() => {}}
    />,
  )
  return readVersion
}

const row = (n: number) => screen.findByRole('button', { name: new RegExp(`v${n}(?!\\d)`) })

describe('VersionHistoryPanel viewing a version', () => {
  it('opens on the current version, with no "not current" banner and no Restore', async () => {
    const read = setup(undefined, true)
    expect(await screen.findByTestId('old-version')).toHaveTextContent('old text of 8')
    expect(read).toHaveBeenCalledWith(8)
    expect(screen.getByText('Current version')).toBeInTheDocument()
    expect(screen.queryByText(/not current/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore this version' })).not.toBeInTheDocument()
  })

  it('clicking a row shows that version in the document area under its top bar, read-only', async () => {
    const read = setup()
    await userEvent.click(await row(7))

    expect(await screen.findByText('old text of 7')).toBeInTheDocument()
    expect(read).toHaveBeenCalledWith(7)
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('prd.md')
    expect(screen.getByText(/ · B$/)).toBeInTheDocument() // the change bar: when, and by whom
    expect(screen.getByText(/^v7 · /)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /v7(?!\d)/ })).toHaveAttribute('aria-current', 'true')
    expect(screen.queryByText(/not current/)).not.toBeInTheDocument()
  })

  it('shows an error with Retry when the version cannot be read', async () => {
    const read = vi.fn(async (n: number) => {
      if (n === 7 && read.mock.calls.filter(([x]) => x === 7).length === 1) throw { detail: 'content unavailable' }
      return { version: v(n, 0, 'B'), content: n === 7 ? 'recovered' : `text ${n}` }
    })
    setup(read)
    await userEvent.click(await row(7))
    expect(await screen.findByText('content unavailable')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('old-version')).toHaveTextContent('recovered')
  })

  it('renders a version over 150,000 characters whole, exactly as read', async () => {
    const big = ('x'.repeat(99) + '\n').repeat(2_000) + 'y'.repeat(20_000)
    setup(vi.fn(async (n: number) => ({ version: v(n, 0, 'A'), content: n === 7 ? big : 'small' })))
    await userEvent.click(await row(7))
    await vi.waitFor(() => expect(screen.getByTestId('old-version').textContent).toBe(big))
  })

  it('moves the selection with the arrow keys and picks a row with Enter', async () => {
    const read = setup()
    const first = await row(8)
    first.focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(await screen.findByText('old text of 7')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /v7(?!\d)/ })).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(read).toHaveBeenCalledWith(6)
  })
})
