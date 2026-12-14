import { useEffect } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel, type VersionHistoryPanelProps } from './VersionHistoryPanel'
import { dayLabel } from './historyFormat'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'

vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const NOW = new Date(2026, 11, 12, 15, 0)
const at = (daysAgo: number, hour: number, minute = 0) => new Date(2026, 11, 12 - daysAgo, hour, minute).toISOString()
const ver = (number: number, createdAt: string, label = 'Bryan', extra: Partial<VersionSummary> = {}): VersionSummary => ({
  number, author: { userId: label, label }, source: 'web', createdAt, ...extra,
})
// v3 current, v2 named, v1 yesterday.
const LIST = [ver(3, at(0, 12, 24)), ver(2, at(0, 11, 0), 'Ana', { name: 'Approved' }), ver(1, at(1, 16, 10), 'Cy')]
const read = async (n: number): Promise<VersionContent> => ({ version: LIST.find((x) => x.number === n)!, content: `body ${n}` })

function setup(props: Partial<VersionHistoryPanelProps> = {}) {
  return render(
    <VersionHistoryPanel documentName="prd.md" listVersions={async () => ({ versions: LIST })} readVersion={read}
      renderVersion={(r) => <div data-testid="plain">{r.content}</div>} onClose={() => {}} contentType="text/markdown" {...props} />,
  )
}
const menu = async (n: number) => userEvent.click(await screen.findByRole('button', { name: `More actions for version ${n}` }))
const items = async () => (await screen.findAllByRole('menuitem')).map((i) => i.textContent)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  window.localStorage.clear()
})
afterEach(() => vi.useRealTimers())

describe('version list', () => {
  it('groups rows under TODAY and YESTERDAY, newest first, with a Current badge on the current version', async () => {
    setup()
    const list = within(await screen.findByRole('complementary', { name: 'Version history' }))
    await list.findByText('TODAY')
    expect(list.getByText('YESTERDAY')).toBeInTheDocument()
    const rows = list.getAllByRole('button', { name: /v\d+(?!\d)/ })
    expect(rows.map((r) => r.getAttribute('data-version'))).toEqual(['3', '2', '1'])
    expect(within(rows[0]!).getByText('Current')).toBeInTheDocument()
    expect(within(rows[1]!).getByText('Approved')).toBeInTheDocument()
  })

  it('labels older days as month and day, in capitals', () => {
    expect(dayLabel(new Date(2026, 11, 11, 9).toISOString(), NOW)).toBe('YESTERDAY')
    expect(dayLabel(new Date(2026, 11, 9, 9).toISOString(), NOW)).toMatch(/^DEC 9$/)
    expect(dayLabel(new Date(2025, 11, 9, 9).toISOString(), NOW)).toMatch(/^DEC 9, 2025$/)
  })

  it('gives the same author the same dot colour, and different authors can differ', async () => {
    setup({ listVersions: async () => ({ versions: [ver(3, at(0, 12), 'Ana'), ver(2, at(0, 9), 'Cy'), ver(1, at(0, 6), 'Ana')] }) })
    const dots = (await screen.findAllByRole('button', { name: /v\d+(?!\d)/ })).map((r) => r.querySelector('[aria-hidden="true"].rounded-full')!.className)
    expect(dots[0]).toBe(dots[2])
  })

  it('does not put buttons in the rows, only the ⋮ menu beside them', async () => {
    setup()
    const row = await screen.findByRole('button', { name: /v2(?!\d)/ })
    expect(within(row).queryAllByRole('button')).toHaveLength(0)
  })
})

describe('row menu', () => {
  const restore = { currentHash: 'h', run: vi.fn(), onDone: vi.fn() }

  it('offers Restore, Compare, Name and Copy link on an older version to someone who may edit', async () => {
    setup({ restore, renameVersion: vi.fn(), linkFor: () => 'https://x/y' })
    await menu(1)
    expect(await items()).toEqual(['Restore this version', 'Compare with current', 'Name version', 'Copy link'])
  })

  it('says Rename on a named version', async () => {
    setup({ restore, renameVersion: vi.fn() })
    await menu(2)
    expect(await items()).toContain('Rename version')
  })

  it('offers neither Restore nor Name to a reader, nor Compare with current on the current version', async () => {
    setup()
    await menu(1)
    expect(await items()).toEqual(['Compare with current'])
    await userEvent.keyboard('{Escape}')
    // Nothing is left to offer on the current version, so it has no menu at all.
    expect(screen.queryByRole('button', { name: 'More actions for version 3' })).not.toBeInTheDocument()
  })

  it('has no Compare with… item: Compare two on the list replaces it', async () => {
    setup({ linkFor: () => 'https://x/y' })
    await menu(1)
    expect(await items()).not.toContain('Compare with…')
  })

  it('never offers Restore on the current version', async () => {
    setup({ restore, linkFor: () => 'https://x/y' })
    await menu(3)
    expect(await items()).toEqual(['Copy link'])
  })
})

function Changes({ prev, cur, ctl }: { prev: VersionContent | null; cur: VersionContent; ctl: { activeChange?: number; onCount: (n: number) => void } }) {
  const { onCount } = ctl
  useEffect(() => onCount(prev ? 4 : 0), [prev, onCount])
  return <div data-testid="changes">{`${prev?.content ?? 'none'} -> ${cur.content} @${ctl.activeChange ?? '-'}`}</div>
}

describe('Show changes', () => {
  const changes = vi.fn<NonNullable<VersionHistoryPanelProps['renderChanges']>>()
  beforeEach(() => {
    changes.mockReset()
    changes.mockImplementation((prev, cur, ctl) => <Changes prev={prev} cur={cur} ctl={ctl} />)
  })

  it('draws the version with its changes against the nearest older version, and counts the edits', async () => {
    setup({ renderChanges: changes })
    await userEvent.click(await screen.findByRole('button', { name: /v2(?!\d)/ }))
    expect(await screen.findByTestId('changes')).toHaveTextContent('body 1 -> body 2 @-')
    expect(screen.queryByTestId('plain')).not.toBeInTheDocument()
    expect(await screen.findByText(/^v2 · 4 edits since /)).toBeInTheDocument()
  })

  it('passes null for the oldest version and disables the arrows when there are no changes', async () => {
    setup({ renderChanges: changes })
    await userEvent.click(await screen.findByRole('button', { name: /v1(?!\d)/ }))
    expect(await screen.findByTestId('changes')).toHaveTextContent('none -> body 1')
    expect(screen.queryByRole('button', { name: 'Next change' })).not.toBeInTheDocument()
  })

  it('steps through the changes with the arrows', async () => {
    setup({ renderChanges: changes })
    await userEvent.click(await screen.findByRole('button', { name: /v2(?!\d)/ }))
    await screen.findByText(/4 edits/)
    await userEvent.click(screen.getByRole('button', { name: 'Next change' }))
    expect(screen.getByTestId('changes')).toHaveTextContent('@0')
    await userEvent.click(screen.getByRole('button', { name: 'Next change' }))
    expect(screen.getByTestId('changes')).toHaveTextContent('@1')
    await userEvent.click(screen.getByRole('button', { name: 'Previous change' }))
    expect(screen.getByTestId('changes')).toHaveTextContent('@0')
  })

  it('switches to the plain version when unchecked, hides the count, and remembers the choice', async () => {
    const { unmount } = setup({ renderChanges: changes })
    await userEvent.click(await screen.findByRole('button', { name: /v2(?!\d)/ }))
    await screen.findByText(/4 edits/)
    await userEvent.click(screen.getByRole('button', { name: 'View' }))
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Highlight changes' }))

    expect(await screen.findByTestId('plain')).toHaveTextContent('body 2')
    expect(screen.queryByTestId('changes')).not.toBeInTheDocument()
    expect(screen.queryByText(/ edits? since /)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Next change' })).not.toBeInTheDocument()

    unmount()
    setup({ renderChanges: changes })
    await userEvent.click(await screen.findByRole('button', { name: 'View' }))
    expect(await screen.findByRole('menuitemcheckbox', { name: 'Highlight changes' })).toHaveAttribute('aria-checked', 'false')
    expect(await screen.findByTestId('plain')).toBeInTheDocument()
  })

  it('is on by default', async () => {
    setup({ renderChanges: changes })
    await userEvent.click(await screen.findByRole('button', { name: 'View' }))
    expect(await screen.findByRole('menuitemcheckbox', { name: 'Highlight changes' })).toHaveAttribute('aria-checked', 'true')
  })

  it('has no Highlight changes option and no count when the owner gives no renderChanges', async () => {
    setup()
    await screen.findByTestId('plain')
    await userEvent.click(screen.getByRole('button', { name: 'View' }))
    expect(await screen.findByRole('menuitemradio', { name: 'Rendered' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Highlight changes' })).not.toBeInTheDocument()
    expect(screen.queryByText(/edits/)).not.toBeInTheDocument()
  })

  it('Source shows the source diff of the previous version against the selected one, with no pickers', async () => {
    setup({ renderChanges: changes })
    await userEvent.click(await screen.findByRole('button', { name: /v2(?!\d)/ }))
    await screen.findByTestId('changes')
    await userEvent.click(screen.getByRole('button', { name: 'View' }))
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Source' }))
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'From version' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'View' }))
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Rendered' }))
    expect(await screen.findByTestId('changes')).toBeInTheDocument()
  })
})

describe('when the document is newer than the newest listed version', () => {
  // v1 "abc", then the document saved as "": no version records the empty text, so no listed hash is the document's.
  const hashed = LIST.map((x) => ({ ...x, contentHash: `hash${x.number}` }))
  const restore = { currentHash: 'hash-of-empty-text', run: vi.fn(), onDone: vi.fn() }

  it('gives no row the Current badge and offers Restore and Compare with current on every version, the newest included', async () => {
    setup({ listVersions: async () => ({ versions: hashed }), restore })
    const list = within(await screen.findByRole('complementary', { name: 'Version history' }))
    await list.findAllByRole('button', { name: /v\d+(?!\d)/ })
    expect(list.queryByText('Current')).not.toBeInTheDocument()
    expect(screen.queryByText('Current version')).not.toBeInTheDocument()
    // The newest version is selected, and the top bar offers Restore as usual.
    expect(await screen.findByRole('button', { name: 'Restore this version' })).toBeInTheDocument()
    await menu(3)
    expect(await items()).toEqual(['Restore this version', 'Compare with current'])
  })

  it('compares the newest version with the nearest older one, never with itself', async () => {
    setup({ listVersions: async () => ({ versions: hashed }), restore })
    await menu(3)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Compare with current' }))
    expect(await screen.findByText('v2 → v3')).toBeInTheDocument()
  })

  it('marks the version whose hash is the document\'s as Current', async () => {
    setup({ listVersions: async () => ({ versions: hashed }), restore: { ...restore, currentHash: 'hash3' } })
    const list = within(await screen.findByRole('complementary', { name: 'Version history' }))
    expect(await list.findByText('Current')).toBeInTheDocument()
    expect(screen.getByText('Current version')).toBeInTheDocument()
  })

  it('treats the newest listed version as current for a read-only viewer', async () => {
    setup({ listVersions: async () => ({ versions: hashed }) })
    expect(await screen.findByText('Current version')).toBeInTheDocument()
  })
})
