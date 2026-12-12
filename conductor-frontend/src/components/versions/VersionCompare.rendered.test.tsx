import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'
import { VersionCompare } from './VersionCompare'

vi.mock('@monaco-editor/react', () => ({ DiffEditor: () => <div data-testid="diff-editor" /> }))
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const ver = (number: number): VersionSummary => ({
  number, sizeBytes: 30, contentHash: `hash${number}abcdefabcdef`, author: { label: 'A' }, source: 'web',
  createdAt: '2026-12-01T12:00:00Z',
})
const versions = [ver(9), ver(3)]
const bodies: Record<number, string> = { 3: 'old body', 9: 'new body' }
const read = () => vi.fn(async (n: number): Promise<VersionContent> => ({ version: ver(n), content: bodies[n]! }))
const renderVersion = (v: VersionContent) => <div data-testid="pane">{v.content}</div>

function setup(contentType: string, withRender = true) {
  render(<VersionCompare versions={versions} initialFrom={3} initialTo={9} readVersion={read()}
    renderVersion={withRender ? renderVersion : undefined} contentType={contentType} onOpenVersion={vi.fn()} />)
}

describe('VersionCompare rendered view', () => {
  it.each(['text/html', 'text/markdown'])('shows both %s versions side by side', async (type) => {
    setup(type)
    await screen.findByTestId('diff-editor')
    await userEvent.click(screen.getByRole('button', { name: 'Rendered' }))
    const panes = await screen.findAllByTestId('pane')
    expect(panes.map((p) => p.textContent)).toEqual(['old body', 'new body'])
    expect(screen.queryByTestId('diff-editor')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('rendered-compare')).getByText('From · version 3')).toBeInTheDocument()
  })

  it('stacks the panes below 768px and puts them in two columns from there', async () => {
    setup('text/html')
    await screen.findByTestId('diff-editor')
    await userEvent.click(screen.getByRole('button', { name: 'Rendered' }))
    const grid = await screen.findByTestId('rendered-compare')
    expect(grid).toHaveClass('grid-cols-1', 'md:grid-cols-2')
  })

  it('returns to the source diff', async () => {
    setup('text/markdown')
    await screen.findByTestId('diff-editor')
    await userEvent.click(screen.getByRole('button', { name: 'Rendered' }))
    await userEvent.click(screen.getByRole('button', { name: 'Source' }))
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument()
  })

  it.each(['application/json', 'text/plain'])('does not offer Rendered for %s', async (type) => {
    setup(type)
    await screen.findByTestId('diff-editor')
    expect(screen.getByRole('button', { name: 'Rendered' })).toBeDisabled()
  })

  it('does not offer Rendered without a renderer', async () => {
    setup('text/html', false)
    await screen.findByTestId('diff-editor')
    expect(screen.getByRole('button', { name: 'Rendered' })).toBeDisabled()
  })
})
