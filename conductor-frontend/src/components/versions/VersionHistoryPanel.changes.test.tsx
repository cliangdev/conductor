import { useEffect } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { VersionHistoryPanel } from './VersionHistoryPanel'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'

vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const ver = (number: number): VersionSummary => ({
  number, author: { userId: 'a', label: 'Ana' }, source: 'web', createdAt: new Date(2026, 11, 12, 9 + number).toISOString(),
})
const LIST = [ver(2), ver(1)]
const read = async (n: number): Promise<VersionContent> => ({ version: LIST.find((x) => x.number === n)!, content: `body ${n}` })

function Probe({ count, active, onCount }: { count: number; active?: number; onCount: (n: number) => void }) {
  useEffect(() => onCount(count), [count, onCount])
  return <div data-testid="changes">{`active:${active ?? '-'}`}</div>
}

function setup(count: number) {
  return render(
    <VersionHistoryPanel listVersions={async () => ({ versions: LIST })} readVersion={read} onClose={() => {}}
      contentType="text/markdown" renderVersion={(r) => <div>{r.content}</div>}
      renderChanges={(_p, _c, ctl) => <Probe count={count} active={ctl.activeChange} onCount={ctl.onCount} />} />,
  )
}
const view = async (n: number) => userEvent.click(await screen.findByRole('button', { name: new RegExp(`^v${n} ·`) }))

beforeEach(() => window.localStorage.clear())

describe('changes strip', () => {
  it('shows the count with singular and plural', async () => {
    setup(1)
    await view(2)
    expect(await screen.findByText(/Changes from v1 · 1 edit$/)).toBeInTheDocument()
  })

  it('steps with the arrows and wraps at both ends', async () => {
    setup(2)
    await view(2)
    await screen.findByText(/2 edits/)
    const next = screen.getByRole('button', { name: 'Next change' })
    const prev = screen.getByRole('button', { name: 'Previous change' })
    await userEvent.click(next); expect(screen.getByTestId('changes')).toHaveTextContent('active:0')
    await userEvent.click(next); expect(screen.getByTestId('changes')).toHaveTextContent('active:1')
    await userEvent.click(next); expect(screen.getByTestId('changes')).toHaveTextContent('active:0')
    await userEvent.click(prev); expect(screen.getByTestId('changes')).toHaveTextContent('active:1')
  })

  it('reads "No changes from v1" and disables the arrows at zero', async () => {
    setup(0)
    await view(2)
    expect(await screen.findByText('No changes from v1')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next change' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Previous change' })).toBeDisabled()
  })

  it('hides the count and arrows when the renderer skipped (-1)', async () => {
    setup(-1)
    await view(2)
    await screen.findByText('Changes from v1')
    expect(screen.queryByText(/\d+ edits?\b/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Next change' })).not.toBeInTheDocument()
  })

  it('has no "Changes from" text on the oldest version', async () => {
    setup(0)
    await view(1)
    await screen.findByTestId('changes')
    expect(screen.queryByText(/Changes from/)).not.toBeInTheDocument()
    expect(screen.getByText('First version')).toBeInTheDocument()
  })
})

describe('version reads are cached', () => {
  it('reads each version once while stepping back and forth with Show changes on', async () => {
    const list = [ver(3), ver(2), ver(1)]
    const reads: number[] = []
    const counting = async (n: number): Promise<VersionContent> => { reads.push(n); return { version: list.find((x) => x.number === n)!, content: `body ${n}` } }
    render(
      <VersionHistoryPanel listVersions={async () => ({ versions: list })} readVersion={counting} onClose={() => {}}
        contentType="text/markdown" renderVersion={(r) => <div>{r.content}</div>}
        renderChanges={(_p, c, ctl) => <Probe count={1} active={ctl.activeChange} onCount={ctl.onCount} key={c.version.number} />} />,
    )
    await screen.findByText(/Changes from v2 · 1 edit/)
    await userEvent.click(await screen.findByRole('button', { name: /^v2 ·/ }))
    await screen.findByText(/Changes from v1 · 1 edit/)
    await userEvent.click(await screen.findByRole('button', { name: /^v3 ·/ }))
    await screen.findByText(/Changes from v2 · 1 edit/)
    await userEvent.click(await screen.findByRole('button', { name: /^v2 ·/ }))
    await screen.findByText(/Changes from v1 · 1 edit/)
    expect([...reads].sort()).toEqual([1, 2, 3])
  })
})
