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

function setup(onClose = vi.fn()) {
  render(
    <VersionHistoryPanel listVersions={async () => ({ versions: LIST })}
      readVersion={async (n) => ({ version: LIST.find((x) => x.number === n)!, content: `body ${n}` })}
      renderVersion={(r) => <div data-testid="plain">{r.content}</div>} onClose={onClose}
      renderChanges={(prev, cur) => <div data-testid="changes">{`${prev?.content ?? '-'} > ${cur.content}`}</div>}
      restore={{ currentHash: 'h', run: vi.fn(), onDone: vi.fn() }} linkFor={() => 'https://x'} />,
  )
}

describe('history mode on a phone', () => {
  beforeEach(() => window.localStorage.clear())

  it('is full screen with a back arrow and the version title, and no side column', async () => {
    const onClose = vi.fn()
    setup(onClose)
    await waitFor(() => expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^v3 · /))
    expect(screen.queryByRole('complementary', { name: 'Version history' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Document history' }).className).toContain('fixed')
    await userEvent.click(screen.getByRole('button', { name: 'Exit history' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('opens the versions in a sheet from the Versions button, and choosing a row closes it and shows that version', async () => {
    setup()
    await screen.findByTestId('changes')
    await userEvent.click(screen.getByRole('button', { name: 'Versions' }))
    const sheet = await screen.findByRole('dialog', { name: 'Version history' })
    const row = within(sheet).getByRole('button', { name: /^v1 ·/ })
    expect(row.className).toContain('max-md:min-h-11')
    await userEvent.click(row)

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Version history' })).not.toBeInTheDocument())
    expect(await screen.findByTestId('changes')).toHaveTextContent('- > body 1')
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(/^v1 · /)
  })

  it('keeps the Show changes toggle in the sheet', async () => {
    setup()
    await screen.findByTestId('changes')
    expect(screen.queryByRole('checkbox', { name: 'Show changes' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Versions' }))
    const sheet = await screen.findByRole('dialog', { name: 'Version history' })
    await userEvent.click(within(sheet).getByRole('checkbox', { name: 'Show changes' }))
    await userEvent.keyboard('{Escape}')
    expect(await screen.findByTestId('plain')).toBeInTheDocument()
  })

  it('puts Restore, Compare, Copy link in the overflow menu of the version on screen', async () => {
    setup()
    await screen.findByTestId('changes')
    await userEvent.click(screen.getByRole('button', { name: 'Versions' }))
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^v2 ·/ }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: 'More actions for version 2' }))
    const names = (await screen.findAllByRole('menuitem')).map((i) => i.textContent)
    expect(names).toEqual(['Restore this version', 'Compare with current', 'Compare with…', 'Copy link'])
  })
})
