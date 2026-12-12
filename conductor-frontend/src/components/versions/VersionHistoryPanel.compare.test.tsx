import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionSummary } from '@/lib/document-versions-api'

vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const v = (number: number): VersionSummary => ({
  number, sizeBytes: 10, author: { label: `Author ${number}` }, source: 'web', createdAt: '2026-12-01T12:00:00Z',
})

function setup() {
  const read = vi.fn(async (n: number) => ({ version: v(n), content: `text ${n}` }))
  render(
    <VersionHistoryPanel listVersions={async () => ({ versions: [v(8), v(7)] })} readVersion={read}
      renderVersion={(r) => <div data-testid="body">{r.content}</div>} onClose={() => {}} contentType="text/markdown" />,
  )
  return read
}

const menu = async (n: number) => userEvent.click(await screen.findByRole('button', { name: `More actions for version ${n}` }))

describe('VersionHistoryPanel compare', () => {
  it('Compare with current opens the compare view in the document area, and the arrow goes back to the version', async () => {
    const read = setup()
    await menu(8)
    expect(screen.queryByRole('menuitem', { name: 'Compare with current' })).not.toBeInTheDocument()
    await userEvent.keyboard('{Escape}')

    await menu(7)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Compare with current' }))
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Comparing v7 → v8')
    expect(read).toHaveBeenCalledWith(7)
    expect(read).toHaveBeenCalledWith(8)
    // The list stays; only the document area changes.
    expect(screen.getByRole('complementary', { name: 'Version history' })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Back to version' }))
    expect(await screen.findByTestId('body')).toHaveTextContent('text 8')
    expect(screen.queryByTestId('diff-editor')).not.toBeInTheDocument()
  })

  it('Compare with… opens the compare view with From and To pickers', async () => {
    setup()
    await menu(7)
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Compare with…' }))
    expect(await screen.findByRole('combobox', { name: 'From version' })).toHaveValue('7')
    expect(screen.getByRole('combobox', { name: 'To version' })).toHaveValue('8')
  })
})
