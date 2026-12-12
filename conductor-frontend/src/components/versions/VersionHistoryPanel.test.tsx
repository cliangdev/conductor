import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionPage, VersionSummary } from '@/lib/document-versions-api'

const base = Date.UTC(2026, 11, 1, 12, 0)
function version(number: number, minutes: number, label: string, userId: string | null = null): VersionSummary {
  return {
    number, author: { userId, label }, source: 'agent', sizeBytes: null,
    createdAt: new Date(base + minutes * 60_000).toISOString(),
  }
}

/** v14 by a person, then v2 to v13 by an agent within 10 minutes, then v1 by the agent long before. */
function twelveThenOne(): VersionSummary[] {
  const list = [version(14, 60, 'Bryan', 'u1')]
  for (let n = 13; n >= 2; n--) list.push(version(n, 40 + (n - 2) * 0.5, 'Claude'))
  list.push(version(1, -600, 'Claude'))
  return list
}

function renderPanel(props: Partial<React.ComponentProps<typeof VersionHistoryPanel>> = {}) {
  return render(
    <VersionHistoryPanel
      listVersions={async () => ({ versions: twelveThenOne() })}
      readVersion={async (n) => ({ version: version(n, 0, 'Claude'), content: `body ${n}` })}
      renderVersion={(r) => <div data-testid="rendered">{r.content}</div>}
      onClose={() => {}}
      {...props}
    >
      <div>current doc</div>
    </VersionHistoryPanel>,
  )
}

describe('VersionHistoryPanel list', () => {
  it('shows 12 agent saves within 10 minutes then 1 person save as 2 entries, and expanding shows the 12', async () => {
    renderPanel({ listVersions: async () => ({ versions: twelveThenOne().slice(0, 13) }) })
    const group = await screen.findByRole('button', { name: /Claude/ })
    expect(screen.getByText('v14')).toBeInTheDocument()
    expect(screen.getByText(/12 saves/)).toBeInTheDocument()
    expect(screen.queryByText('v7')).not.toBeInTheDocument()

    await userEvent.click(group)
    for (let n = 2; n <= 13; n++) expect(screen.getByText(`v${n}`)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /View version/ })).toHaveLength(13)
  })

  it('shows a loading state, then an empty state for a document with one version', async () => {
    let resolve!: (p: VersionPage) => void
    renderPanel({ listVersions: () => new Promise<VersionPage>((r) => { resolve = r }) })
    expect(screen.getByRole('status', { name: 'Loading history' })).toBeInTheDocument()
    await act(async () => resolve({ versions: [version(1, 0, 'Bryan', 'u1')] }))
    expect(await screen.findByText('No earlier versions')).toBeInTheDocument()
  })

  it('shows an error with Retry that loads the list again', async () => {
    const list = vi.fn()
      .mockRejectedValueOnce({ detail: 'boom' })
      .mockResolvedValueOnce({ versions: [version(2, 5, 'Bryan', 'u1'), version(1, 0, 'Claude')] })
    renderPanel({ listVersions: list })
    expect(await screen.findByText('boom')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('v2')).toBeInTheDocument()
    expect(list).toHaveBeenCalledTimes(2)
  })
})

describe('VersionHistoryPanel paging', () => {
  let trigger: () => void = () => {}
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) { trigger = () => cb([{ isIntersecting: true }]) }
      observe() {}
      disconnect() {}
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('loads the next page when the end of the list scrolls into view, with the cursor it was given', async () => {
    const list = vi.fn(async (cursor: string | null): Promise<VersionPage> => cursor === null
      ? { versions: [version(4, 30, 'Bryan', 'u1'), version(3, 0, 'Claude')], nextCursor: '3' }
      : { versions: [version(2, -600, 'Ana', 'u2'), version(1, -1200, 'Cy', 'u3')], nextCursor: null })
    renderPanel({ listVersions: list })
    await screen.findByText('v4')
    expect(screen.queryByText('v1')).not.toBeInTheDocument()

    act(() => trigger())
    expect(await screen.findByText('v1')).toBeInTheDocument()
    expect(list).toHaveBeenLastCalledWith('3')
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2))
  })
})

describe('VersionHistoryPanel Escape', () => {
  it('closes on Escape from the panel, but not from a text field', async () => {
    const onClose = vi.fn()
    render(
      <VersionHistoryPanel
        listVersions={async () => ({ versions: [version(2, 5, 'Bryan', 'u1'), version(1, -600, 'Claude')] })}
        readVersion={async (n) => ({ version: version(n, 0, 'Claude'), content: '' })}
        renderVersion={() => null}
        onClose={onClose}
      >
        <textarea aria-label="draft" />
      </VersionHistoryPanel>,
    )
    await screen.findByText('v2')
    await userEvent.type(screen.getByLabelText('draft'), 'x{Escape}')
    expect(onClose).not.toHaveBeenCalled()

    screen.getByRole('complementary', { name: 'Version history' }).focus()
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
