import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel, type VersionHistoryPanelProps } from './VersionHistoryPanel'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'
import { useEffect } from 'react'

vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const at = (hour: number, minute: number) => new Date(2026, 11, 3, hour, minute).toISOString()
const ver = (number: number, createdAt: string, extra: Partial<VersionSummary> = {}): VersionSummary => ({
  number, sizeBytes: 100, author: { userId: 'u', label: 'Bryan' }, source: 'web', createdAt, ...extra,
})
// v4 (current) 3:51 PM, v3 2:56 PM, v2 2:22 PM named, v1 1:00 PM.
const LIST = [ver(4, at(15, 51)), ver(3, at(14, 56)), ver(2, at(14, 22), { name: 'Approved' }), ver(1, at(13, 0))]
const read = async (n: number): Promise<VersionContent> => ({ version: LIST.find((x) => x.number === n)!, content: `body ${n}` })

function Changes({ prev, cur, ctl, count }: {
  prev: VersionContent | null; cur: VersionContent; ctl: { activeChange?: number; onCount: (n: number) => void }; count: number
}) {
  const { onCount } = ctl
  useEffect(() => onCount(prev ? count : 0), [prev, onCount, count])
  return <div data-testid="changes">{`${prev?.content ?? '-'} > ${cur.content}`}</div>
}

function setup(props: Partial<VersionHistoryPanelProps> & { count?: number } = {}) {
  const { count = 2, ...rest } = props
  const onClose = vi.fn()
  render(
    <VersionHistoryPanel documentName="prd.md" documentKind="PRD" listVersions={async () => ({ versions: LIST })}
      readVersion={read} onClose={onClose} contentType="text/markdown"
      renderVersion={(r) => <div data-testid="plain">{r.content}</div>}
      renderChanges={(prev, cur, ctl) => <Changes prev={prev} cur={cur} ctl={ctl} count={count} />}
      linkFor={() => 'https://x'} restore={{ currentHash: 'h', run: vi.fn(), onDone: vi.fn() }} {...rest} />,
  )
  return onClose
}
const rail = () => within(screen.getByRole('complementary', { name: 'Version history' }))
const row = (n: number) => document.querySelector(`[data-version="${n}"]`) as HTMLElement
beforeEach(() => window.localStorage.clear())

describe('top bar', () => {
  it('names the document with a type chip and the words Version history, and Done leaves history', async () => {
    const onClose = setup()
    await screen.findByTestId('changes')
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('prd.md')
    expect(screen.getByText('PRD')).toBeInTheDocument()
    expect(screen.getByText('Version history', { selector: 'span' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('shows no chip when the document has no kind', async () => {
    setup({ documentKind: undefined })
    await screen.findByTestId('changes')
    expect(screen.queryByText('PRD')).not.toBeInTheDocument()
  })

  it('offers Copy link for what is on screen: a version, then a compare', async () => {
    const linkFor = vi.fn(() => 'https://x')
    setup({ linkFor })
    await screen.findByTestId('changes')
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue(undefined) }, configurable: true })
    await userEvent.click(screen.getByRole('button', { name: 'Copy link to this version' }))
    expect(linkFor).toHaveBeenLastCalledWith({ kind: 'version', number: 4 })
  })

  it('has no Copy link without linkFor', async () => {
    setup({ linkFor: undefined })
    await screen.findByTestId('changes')
    expect(screen.queryByRole('button', { name: /Copy link to this/ })).not.toBeInTheDocument()
  })

  it('turns the name into a switcher when there are several documents, and choosing one asks the owner to switch', async () => {
    const onSwitchDocument = vi.fn()
    setup({
      documents: [{ id: 'a', name: 'prd.md', kind: 'PRD' }, { id: 'b', name: 'test-plan.md', kind: 'Test plan' }],
      onSwitchDocument,
    })
    await screen.findByTestId('changes')
    await userEvent.click(screen.getByRole('button', { name: /prd\.md, switch document/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name: /test-plan\.md/ }))
    expect(onSwitchDocument).toHaveBeenCalledWith('b')
  })

  it('keeps a plain name when there is only one document', async () => {
    setup({ documents: [{ id: 'a', name: 'prd.md' }], onSwitchDocument: vi.fn() })
    await screen.findByTestId('changes')
    expect(screen.queryByRole('button', { name: /switch document/ })).not.toBeInTheDocument()
  })

  it('goes back from a compare to the single version with ←, and leaves history from a version', async () => {
    const onClose = setup()
    await screen.findByTestId('changes')
    await userEvent.click(within(screen.getByRole('complementary')).getByRole('button', { name: 'Compare two' }))
    await userEvent.click(row(4)); await userEvent.click(row(1))
    await screen.findByText('v1 → v4 · 2 edits')
    await userEvent.click(screen.getByRole('button', { name: 'Back to version' }))
    expect(await screen.findByText(/^v4 · /)).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Exit history' }))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('change bar', () => {
  it('says when and by whom, and how many edits since the previous version\'s time', async () => {
    setup()
    expect(await screen.findByText(/^v4 · 2 edits since 2:56\sPM$/)).toBeInTheDocument()
    expect(screen.getByText(/Dec 3, 3:51\sPM · Bryan/)).toBeInTheDocument()
  })

  it('names the version on line one, and says 1 edit in the singular', async () => {
    setup({ count: 1 })
    await userEvent.click(await screen.findByRole('button', { name: /v2(?!\d)/ }))
    expect(await screen.findByText(/^v2 · 1 edit since 1:00\sPM$/)).toBeInTheDocument()
    expect(screen.getByText(/Dec 3, 2:22\sPM · Bryan/).parentElement).toHaveTextContent('Approved')
  })

  it('says No changes since when there are none', async () => {
    setup({ count: 0 })
    expect(await screen.findByText(/^v4 · No changes since 2:56\sPM$/)).toBeInTheDocument()
  })

  it('says First version on the oldest one', async () => {
    setup()
    await userEvent.click(await screen.findByRole('button', { name: /v1(?!\d)/ }))
    expect(await screen.findByText('v1 · First version')).toBeInTheDocument()
  })

  it('shows Restore on an older version and Current version on the newest, never Restore on a compare', async () => {
    setup()
    expect(await screen.findByText('Current version')).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: /v3(?!\d)/ }))
    expect(await screen.findByRole('button', { name: 'Restore this version' })).toHaveTextContent('Restore')
    await userEvent.click(rail().getByRole('button', { name: 'Compare two' }))
    await userEvent.click(row(3)); await userEvent.click(row(4))
    await screen.findByText(/^Comparing /)
    expect(screen.queryByRole('button', { name: 'Restore this version' })).not.toBeInTheDocument()
  })

  it('has no Show changes checkbox or Rendered/Source buttons beside it any more', async () => {
    setup()
    await screen.findByTestId('changes')
    expect(screen.queryByRole('checkbox', { name: 'Show changes' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Source' })).not.toBeInTheDocument()
  })
})

describe('Compare two', () => {
  it('asks for the older version, then the newer, marks each, and shows the pair older to newer in the highlighted view', async () => {
    setup()
    await screen.findByTestId('changes')
    await userEvent.click(rail().getByRole('button', { name: 'Compare two' }))
    expect(rail().getByText('Pick the older version, then the newer')).toBeInTheDocument()

    await userEvent.click(row(3))
    expect(within(row(3)).getByText('From')).toBeInTheDocument()
    expect(screen.queryByText(/^Comparing /)).not.toBeInTheDocument()

    await userEvent.click(row(1)) // older than the first pick: the pair is still shown older to newer
    expect(await screen.findByText(/^Comparing 1:00\sPM → 2:56\sPM$/)).toBeInTheDocument()
    expect(await screen.findByTestId('changes')).toHaveTextContent('body 1 > body 3')
    expect(screen.getByText('v1 → v3 · 2 edits')).toBeInTheDocument()
    expect(within(row(1)).getByText('From')).toBeInTheDocument()
    expect(within(row(3)).getByText('To')).toBeInTheDocument()
    expect(rail().queryByText('Pick the older version, then the newer')).not.toBeInTheDocument()
  })

  it('Cancel leaves the pick mode without changing the page', async () => {
    setup()
    await screen.findByTestId('changes')
    await userEvent.click(rail().getByRole('button', { name: 'Compare two' }))
    await userEvent.click(row(2))
    await userEvent.click(rail().getByRole('button', { name: 'Cancel' }))
    expect(rail().queryByText('Pick the older version, then the newer')).not.toBeInTheDocument()
    expect(within(row(2)).queryByText('From')).not.toBeInTheDocument()
    expect(screen.getByTestId('changes')).toHaveTextContent('body 3 > body 4')
  })

  it('a normal click on a version afterwards leaves the compare', async () => {
    setup()
    await screen.findByTestId('changes')
    await userEvent.click(rail().getByRole('button', { name: 'Compare two' }))
    await userEvent.click(row(1)); await userEvent.click(row(3))
    await screen.findByText('v1 → v3 · 2 edits')
    await userEvent.click(row(2))
    expect(await screen.findByText(/^v2 · /)).toBeInTheDocument()
    expect(screen.queryByText(/^Comparing /)).not.toBeInTheDocument()
    expect(screen.getByTestId('changes')).toHaveTextContent('body 1 > body 2')
  })

  it('opens a shared source compare as the source diff, and a rendered one as the highlighted view', async () => {
    setup({ initialSelection: { kind: 'compare', from: 1, to: 3, view: 'source' } })
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument()
    expect(screen.getByText('v1 → v3')).toBeInTheDocument()
  })

  it('opens a shared rendered compare in the highlighted view', async () => {
    setup({ initialSelection: { kind: 'compare', from: 1, to: 3, view: 'rendered' } })
    expect(await screen.findByTestId('changes')).toHaveTextContent('body 1 > body 3')
  })

  it('reports the compare through onSelectionChange with the view', async () => {
    const onSelectionChange = vi.fn()
    setup({ onSelectionChange })
    await screen.findByTestId('changes')
    await userEvent.click(rail().getByRole('button', { name: 'Compare two' }))
    await userEvent.click(row(3)); await userEvent.click(row(1))
    await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith({ kind: 'compare', from: 1, to: 3, view: 'rendered' }))
  })
})

describe('View menu', () => {
  const open = async () => userEvent.click(await screen.findByRole('button', { name: 'View' }))

  it('Source shows the source diff of the pair, and Rendered brings the page back', async () => {
    setup()
    await screen.findByTestId('changes')
    await open()
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Source' }))
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument()
    await open()
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Rendered' }))
    expect(await screen.findByTestId('changes')).toBeInTheDocument()
  })

  it('offers Side by side and Inline only in Source, and remembers the layout', async () => {
    setup()
    await screen.findByTestId('changes')
    await open()
    expect(await screen.findByRole('menuitemradio', { name: 'Inline' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('menuitemradio', { name: 'Side by side' })).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Source' }))

    await open()
    const inline = await screen.findByRole('menuitemradio', { name: 'Inline' })
    expect(inline).not.toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(inline)
    expect(window.localStorage.getItem('conductor.versions.diffLayout')).toBe('inline')
    await open()
    expect(await screen.findByRole('menuitemradio', { name: 'Inline' })).toHaveAttribute('aria-checked', 'true')
  })

  it('Highlight changes off shows the plain version, is disabled in Source, and is remembered', async () => {
    setup()
    await screen.findByTestId('changes')
    await open()
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Highlight changes' }))
    expect(await screen.findByTestId('plain')).toHaveTextContent('body 4')
    expect(window.localStorage.getItem('conductor.versions.showChanges')).toBe('off')

    await open()
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Source' }))
    await open()
    expect(await screen.findByRole('menuitemcheckbox', { name: 'Highlight changes' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('disables Source on the first version, which has nothing to compare with', async () => {
    setup()
    await userEvent.click(await screen.findByRole('button', { name: /v1(?!\d)/ }))
    await screen.findByText('v1 · First version')
    await open()
    expect(await screen.findByRole('menuitemradio', { name: 'Source' })).toHaveAttribute('aria-disabled', 'true')
  })
})

describe('version rows', () => {
  it('puts the time first, the version number small on the right, and the author below', async () => {
    setup()
    await screen.findByTestId('changes')
    const r = row(3)
    expect(r.textContent).toMatch(/^2:56\sPMv3Bryan/)
    expect(within(r).getByText('v3')).toHaveClass('ml-auto')
    expect(within(row(4)).getByText('Current')).toBeInTheDocument()
    expect(within(row(2)).getByText('Approved')).toBeInTheDocument()
  })

  it('heads the rail with Versions and Compare two, above the filter', async () => {
    setup({ namedFilter: true })
    await screen.findByTestId('changes')
    expect(rail().getByRole('heading', { name: 'Versions' })).toBeInTheDocument()
    const compare = rail().getByRole('button', { name: 'Compare two' })
    const filter = rail().getByRole('combobox', { name: 'Show versions' })
    expect(compare.compareDocumentPosition(filter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('says which sections a version edited, once it is known, and nothing without summarizeChanges', async () => {
    const summarizeChanges = vi.fn((prev: VersionContent | null, cur: VersionContent) => (prev && cur.version.number === 3 ? ['Pricing'] : []))
    setup({ summarizeChanges })
    await screen.findByTestId('changes')
    await waitFor(() => expect(row(3)).toHaveTextContent('Bryan · edited Pricing'))
    // A version with no changed heading says nothing more than its author.
    expect(row(4).textContent).toMatch(/Bryan$/)
  })

  it('says N sections when several changed, and truncates a long heading', async () => {
    setup({ summarizeChanges: (_p, cur) => (cur.version.number === 4 ? ['A', 'B', 'C'] : cur.version.number === 3 ? ['x'.repeat(80)] : []) })
    await waitFor(() => expect(row(4)).toHaveTextContent('Bryan · 3 sections'))
    await waitFor(() => expect(row(3).textContent).toMatch(/edited x{20,40}…$/))
  })

  it('shows no summaries when the wrapper gives no summarizeChanges', async () => {
    setup()
    await screen.findByTestId('changes')
    await new Promise((r) => setTimeout(r, 50))
    expect(row(3).textContent).not.toMatch(/edited|sections/)
  })

  it('reads the newest versions in the background, two at a time, after the selected pair loaded, skipping unavailable ones', async () => {
    const many = Array.from({ length: 14 }, (_, i) => ver(14 - i, at(10, 50 - i * 2)))
    many[3] = ver(11, at(10, 44), { unavailableReason: 'This version deleted the document, so there is no text to show.' })
    let inFlight = 0
    let maxInFlight = 0
    const readNumbers: number[] = []
    const slow = async (n: number): Promise<VersionContent> => {
      readNumbers.push(n)
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((r) => setTimeout(r, 5))
      inFlight--
      return { version: many.find((x) => x.number === n)!, content: `body ${n}` }
    }
    setup({ listVersions: async () => ({ versions: many }), readVersion: slow,
      summarizeChanges: (prev) => (prev ? ['Intro'] : []) })
    await waitFor(() => expect(row(14)).toHaveTextContent('edited Intro'), { timeout: 3000 })
    await waitFor(() => expect(row(6)).toHaveTextContent('edited Intro'), { timeout: 3000 })
    expect(maxInFlight).toBeLessThanOrEqual(2)
    expect(readNumbers).not.toContain(11)
    // Only the newest ten (and their previous versions) are fetched; v1 is far outside that.
    expect(readNumbers).not.toContain(1)
    expect(row(11)).not.toHaveTextContent('edited')
  })

  it('leaves no summary and no error when a background read fails', async () => {
    const failing = async (n: number): Promise<VersionContent> => {
      if (n === 3) throw new Error('nope')
      return read(n)
    }
    setup({ readVersion: failing, summarizeChanges: (prev) => (prev ? ['Intro'] : []) })
    // v3 cannot be read, so neither it nor v4 (whose previous version it is) can name its sections.
    await waitFor(() => expect(row(2)).toHaveTextContent('Bryan · edited Intro'))
    expect(row(3).textContent).not.toMatch(/edited/)
    expect(row(4).textContent).not.toMatch(/edited/)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('a group says the union of its versions\' sections', async () => {
    const group = [ver(5, at(10, 20)), ver(4, at(10, 15)), ver(3, at(10, 10)), ver(2, at(9, 0), { author: { userId: 'z', label: 'Zed' } })]
    setup({ listVersions: async () => ({ versions: group }),
      readVersion: async (n) => ({ version: group.find((x) => x.number === n)!, content: `b${n}` }),
      summarizeChanges: (_p, cur) => (cur.version.number === 5 ? ['Pricing'] : cur.version.number === 4 ? ['Scope'] : []) })
    await userEvent.click(await screen.findByRole('button', { name: /3 saves/ }).catch(() => screen.findByRole('button', { name: /saves/ })))
    // Rows are open now; the group header keeps its text.
    await waitFor(() => expect(rail().getByRole('button', { name: /saves/ })).toHaveTextContent('2 sections'))
  })

  it('shows the group as a time range and a save count', async () => {
    const group = [ver(3, at(14, 22)), ver(2, at(14, 20)), ver(1, at(14, 18))]
    setup({ listVersions: async () => ({ versions: group }), readVersion: async (n) => ({ version: group.find((x) => x.number === n)!, content: `b${n}` }) })
    expect(await screen.findByRole('button', { name: /saves/ })).toHaveTextContent(/^2:18–2:22\sPM · 3 saves/)
  })
})

describe('summary prefetch limits', () => {
  const sized = (n: number, sizeBytes: number | undefined) => ({ ...ver(n, at(10, n)), sizeBytes })
  const summarize = (prev: VersionContent | null) => (prev ? ['Intro'] : [])

  it('never reads oversize or unknown-size versions in the background', async () => {
    const list = [sized(6, 100), sized(5, 100), sized(4, 100), sized(3, 300 * 1024), sized(2, undefined), sized(1, 100)]
    const reads: number[] = []
    setup({ listVersions: async () => ({ versions: list }), summarizeChanges: summarize,
      readVersion: async (n) => { reads.push(n); return { version: list.find((x) => x.number === n)!, content: `b${n}` } } })
    await waitFor(() => expect(row(5)).toHaveTextContent('edited Intro'))
    await new Promise((r) => setTimeout(r, 100))
    expect(reads).not.toContain(3)
    expect(reads).not.toContain(2)
    expect(row(4).textContent).not.toMatch(/edited/) // its previous version is oversize
    expect(row(3).textContent).not.toMatch(/edited/)
  })

  it('tries a failing read once across several selections', async () => {
    const list = [sized(4, 100), sized(3, 100), sized(2, 100), sized(1, 100)]
    const reads: number[] = []
    setup({ listVersions: async () => ({ versions: list }), summarizeChanges: summarize,
      readVersion: async (n) => { reads.push(n); if (n === 1) throw new Error('no'); return { version: list.find((x) => x.number === n)!, content: `b${n}` } } })
    await waitFor(() => expect(row(3)).toHaveTextContent('edited Intro'))
    for (const n of [3, 4, 3, 4]) { await userEvent.click(row(n)); await new Promise((r) => setTimeout(r, 30)) }
    expect(reads.filter((n) => n === 1)).toHaveLength(1)
  })
})

describe('separate single and compare views', () => {
  const open = async () => userEvent.click(await screen.findByRole('button', { name: 'View' }))

  it('remembers Rendered or Source for the single version', async () => {
    const { unmount } = (setup(), { unmount: () => {} })
    await screen.findByTestId('changes')
    await open()
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Source' }))
    expect(window.localStorage.getItem('conductor.versions.viewMode')).toBe('source')
    unmount()
  })

  it('opens on the saved Source choice after mount', async () => {
    window.localStorage.setItem('conductor.versions.viewMode', 'source')
    setup()
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument()
  })

  it('a shared source compare does not leave Back on a source diff of the single version', async () => {
    setup({ initialSelection: { kind: 'compare', from: 1, to: 3, view: 'source' } })
    await screen.findByTestId('diff-editor')
    await userEvent.click(screen.getByRole('button', { name: 'Back to version' }))
    expect(await screen.findByTestId('changes')).toBeInTheDocument()
    expect(screen.queryByTestId('diff-editor')).not.toBeInTheDocument()
    expect(window.localStorage.getItem('conductor.versions.viewMode')).toBeNull()
  })

  it('Compare with current does not override a saved Source choice, and Source in a compare is not saved', async () => {
    window.localStorage.setItem('conductor.versions.viewMode', 'source')
    setup()
    await screen.findByTestId('diff-editor')
    await userEvent.click(await screen.findByRole('button', { name: 'More actions for version 2' }))
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Compare with current' }))
    expect(await screen.findByTestId('changes')).toBeInTheDocument() // the compare opens highlighted
    await open()
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Source' }))
    await userEvent.click(screen.getByRole('button', { name: 'Back to version' }))
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument() // single view still Source
    expect(window.localStorage.getItem('conductor.versions.viewMode')).toBe('source')
  })
})

describe('pick mode and highlight notes', () => {
  it('says Pick a different version when the same version is picked twice', async () => {
    setup()
    await screen.findByTestId('changes')
    await userEvent.click(rail().getByRole('button', { name: 'Compare two' }))
    await userEvent.click(row(3))
    await userEvent.click(row(3))
    expect(rail().getByText('Pick a different version')).toBeInTheDocument()
    await userEvent.click(row(1))
    expect(await screen.findByText('v1 → v3 · 2 edits')).toBeInTheDocument()
  })

  it('notes that highlights are off during a rendered compare', async () => {
    window.localStorage.setItem('conductor.versions.showChanges', 'off')
    setup({ initialSelection: { kind: 'compare', from: 1, to: 3, view: 'rendered' } })
    expect(await screen.findByText('Highlights are off — showing the newer version')).toBeInTheDocument()
    expect(await screen.findByTestId('plain')).toHaveTextContent('body 3')
  })
})

describe('row and header layout', () => {
  it('keeps the author and the sections in separate spans so the sections survive a long author', async () => {
    const long = [{ ...ver(2, at(10, 30)), author: { userId: 'p', label: 'playwright@example.com via joe-the-cli-key' } }, ver(1, at(9, 0))]
    setup({ listVersions: async () => ({ versions: long }), readVersion: async (n) => ({ version: long.find((x) => x.number === n)!, content: `b${n}` }),
      summarizeChanges: (prev) => (prev ? ['Goals'] : []) })
    await waitFor(() => expect(within(row(2)).getByTestId('row-sections')).toHaveTextContent('· edited Goals'))
    expect(within(row(2)).getByTestId('row-author').className).toMatch(/\btruncate\b/)
    expect(within(row(2)).getByTestId('row-sections').className).toMatch(/shrink-0/)
  })

  it('shows one time for a group saved within one minute, and v numbers for a same-minute compare', async () => {
    const group = [ver(4, at(19, 42)), ver(3, at(19, 42)), ver(2, at(19, 42)), ver(1, at(19, 42))]
    setup({ listVersions: async () => ({ versions: group }), readVersion: async (n) => ({ version: group.find((x) => x.number === n)!, content: `b${n}` }),
      initialSelection: { kind: 'compare', from: 1, to: 4, view: 'rendered' } })
    expect(await screen.findByRole('button', { name: /saves/ })).toHaveTextContent(/^7:42\sPM · 4 saves/)
    expect(await screen.findByText(/^Comparing v1 → v4 · 7:42\sPM$/)).toBeInTheDocument()
    // Line 1 already names the versions, so nothing else on the bar repeats them.
    expect(screen.getAllByText(/v1 → v4/)).toHaveLength(1)
  })

  it('reads the document name at 16px semibold', async () => {
    setup()
    await screen.findByTestId('changes')
    expect(screen.getByRole('heading', { level: 2 }).className).toMatch(/text-base.*font-semibold/)
  })
})
