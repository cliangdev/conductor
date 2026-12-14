import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionSummary } from '@/lib/document-versions-api'

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => false }))
vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const ver = (number: number, minute: number): VersionSummary => ({
  number, author: { userId: 'u', label: 'Bryan' }, source: 'web', createdAt: new Date(2026, 11, 3, 10, minute * 30).toISOString(),
})
const LIST = [ver(3, 3), ver(2, 2), ver(1, 1)]

function setup(onClose = vi.fn(), documents?: { id: string; name: string; kind?: string }[]) {
  render(
    <VersionHistoryPanel documentName="prd.md" documentKind="PRD" documents={documents} onSwitchDocument={vi.fn()}
      listVersions={async () => ({ versions: LIST })}
      readVersion={async (n) => ({ version: LIST.find((x) => x.number === n)!, content: `body ${n}` })}
      renderVersion={(r) => <div data-testid="plain">{r.content}</div>} onClose={onClose}
      renderChanges={(prev, cur) => <div data-testid="changes">{`${prev?.content ?? '-'} > ${cur.content}`}</div>}
      restore={{ currentHash: 'h', run: vi.fn(), onDone: vi.fn() }} linkFor={() => 'https://x'} />,
  )
}

describe('history mode on a phone', () => {
  beforeEach(() => window.localStorage.clear())

  it('is full screen with the document name, a back arrow and Done, and no side column', async () => {
    const onClose = vi.fn()
    setup(onClose)
    await screen.findByTestId('changes')
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('prd.md')
    expect(screen.getByText('PRD')).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: 'Version history' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Document history' }).className).toContain('fixed')
    await userEvent.click(screen.getByRole('button', { name: 'Exit history' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('shows the change bar under the top bar', async () => {
    setup()
    expect(await screen.findByText(/^v3 · /)).toBeInTheDocument()
  })

  it('has a bottom bar with Up, Down, Versions and Restore, each at least 44px tall', async () => {
    setup()
    await screen.findByTestId('changes')
    const bar = screen.getByRole('button', { name: 'Versions' }).parentElement!
    expect(bar.className).toContain('pb-safe')
    for (const name of ['Previous change', 'Next change', 'Versions']) {
      const b = within(bar).getByRole('button', { name })
      expect(b.className).toMatch(/min-h-11|max-md:h-11/)
    }
  })

  it('opens the versions in a sheet from the Versions button, and choosing a row closes it and shows that version', async () => {
    setup()
    await screen.findByTestId('changes')
    await userEvent.click(screen.getByRole('button', { name: 'Versions' }))
    const sheet = await screen.findByRole('dialog', { name: 'Versions' })
    const row = within(sheet).getByRole('button', { name: /v1(?!\d)/ })
    expect(row.className).toContain('max-md:min-h-11')
    await userEvent.click(row)

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Versions' })).not.toBeInTheDocument())
    expect(await screen.findByTestId('changes')).toHaveTextContent('- > body 1')
    expect(screen.getByText('v1 · First version')).toBeInTheDocument()
  })

  it('offers Compare two in the sheet, and the result is an inline source diff or the highlighted page', async () => {
    setup()
    await screen.findByTestId('changes')
    await userEvent.click(screen.getByRole('button', { name: 'Versions' }))
    const sheet = await screen.findByRole('dialog', { name: 'Versions' })
    await userEvent.click(within(sheet).getByRole('button', { name: 'Compare two' }))
    await userEvent.click(within(sheet).getByRole('button', { name: /v3(?!\d)/ }))
    await userEvent.click(within(sheet).getByRole('button', { name: /v1(?!\d)/ }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Versions' })).not.toBeInTheDocument())
    expect(await screen.findByTestId('changes')).toHaveTextContent('body 1 > body 3')
    expect(screen.getByText('v1 → v3')).toBeInTheDocument()
  })

  it('has no Show changes checkbox: Highlight changes lives in the View menu, and layout is not offered', async () => {
    setup()
    await screen.findByTestId('changes')
    expect(screen.queryByRole('checkbox', { name: 'Show changes' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'View' }))
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Highlight changes' }))
    expect(await screen.findByTestId('plain')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'View' }))
    expect(screen.queryByRole('menuitemradio', { name: 'Side by side' })).not.toBeInTheDocument()
  })

  it('puts Restore, Compare, Copy link in the overflow menu of a row in the sheet', async () => {
    setup()
    await screen.findByTestId('changes')
    await userEvent.click(screen.getByRole('button', { name: 'Versions' }))
    await userEvent.click(await screen.findByRole('button', { name: 'More actions for version 2' }))
    const names = (await screen.findAllByRole('menuitem')).map((i) => i.textContent)
    expect(names).toEqual(['Restore this version', 'Compare with current', 'Copy link'])
  })

  it('restores the version on screen from the bottom bar', async () => {
    setup()
    await screen.findByTestId('changes')
    await userEvent.click(screen.getByRole('button', { name: 'Versions' }))
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Versions' })).getByRole('button', { name: /v2(?!\d)/ }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Versions' })).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: 'Restore this version' }))
    expect(await screen.findByText('Restore version 2?')).toBeInTheDocument()
  })

  it('switches document from the name dropdown when there are several', async () => {
    const docs = [{ id: 'a', name: 'prd.md', kind: 'PRD' }, { id: 'b', name: 'notes.md' }]
    setup(vi.fn(), docs)
    await screen.findByTestId('changes')
    await userEvent.click(screen.getByRole('button', { name: /switch document/ }))
    expect(await screen.findByRole('menuitem', { name: /notes\.md/ })).toBeInTheDocument()
  })
})
