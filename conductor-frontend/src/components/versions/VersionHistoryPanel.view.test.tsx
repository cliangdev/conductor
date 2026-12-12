import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionSummary } from '@/lib/document-versions-api'

const v = (number: number, minutes: number, label: string): VersionSummary => ({
  number, author: { label }, source: 'agent', createdAt: new Date(Date.UTC(2026, 11, 1, 12, minutes)).toISOString(),
})

function setup(readVersion = vi.fn(async (n: number) => ({ version: v(n, 0, 'A'), content: `old text of ${n}` }))) {
  render(
    <VersionHistoryPanel
      listVersions={async () => ({ versions: [v(8, 50, 'A'), v(7, 20, 'B'), v(6, 0, 'C')] })}
      readVersion={readVersion}
      renderVersion={(r) => <article data-testid="old-version">{r.content}</article>}
      onClose={() => {}}
    >
      <div data-testid="current">current document with comments</div>
    </VersionHistoryPanel>,
  )
  return readVersion
}

describe('VersionHistoryPanel viewing a version', () => {
  it('renders version 7 read-only under the banner, hides the current document, and Back to current restores it', async () => {
    const read = setup()
    await userEvent.click(await screen.findByRole('button', { name: 'View version 7' }))

    expect(await screen.findByText('Viewing version 7, not current')).toBeInTheDocument()
    expect(await screen.findByTestId('old-version')).toHaveTextContent('old text of 7')
    expect(screen.queryByTestId('current')).not.toBeInTheDocument()
    expect(read).toHaveBeenCalledWith(7)

    await userEvent.click(screen.getByRole('button', { name: 'Back to current' }))
    expect(screen.getByTestId('current')).toHaveTextContent('current document with comments')
    expect(screen.queryByTestId('old-version')).not.toBeInTheDocument()
    expect(screen.queryByText(/not current/)).not.toBeInTheDocument()
  })

  it('shows an error with Retry when the version cannot be read', async () => {
    const read = vi.fn()
      .mockRejectedValueOnce({ detail: 'content unavailable' })
      .mockResolvedValueOnce({ version: v(7, 0, 'B'), content: 'recovered' })
    setup(read)
    await userEvent.click(await screen.findByRole('button', { name: 'View version 7' }))
    expect(await screen.findByText('content unavailable')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('old-version')).toHaveTextContent('recovered')
  })

  it('renders a version over 150,000 characters whole, exactly as read', async () => {
    const big = ('x'.repeat(99) + '\n').repeat(2_000) + 'y'.repeat(20_000)
    setup(vi.fn(async (n: number) => ({ version: v(n, 0, 'A'), content: big })))
    await userEvent.click(await screen.findByRole('button', { name: 'View version 7' }))
    const node = await screen.findByTestId('old-version')
    expect(node.textContent).toBe(big)
  })
})
