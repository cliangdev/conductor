import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'
import { SIDE_BY_SIDE_MIN_WIDTH, VersionCompare } from './VersionCompare'

const diffProps = vi.fn()
vi.mock('@monaco-editor/react', async () => {
  const React = await import('react')
  return {
    DiffEditor: (props: Record<string, unknown>) => {
      diffProps(props)
      return React.createElement('div', { 'data-testid': 'diff-editor' })
    },
  }
})
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const ver = (number: number): VersionSummary => ({
  number, contentHash: `h${number}`, sizeBytes: 10, author: { label: 'Pat' }, source: 'web',
  createdAt: `2026-12-1${number}T10:00:00Z`,
})
const versions = [ver(2), ver(1)]
const read = async (n: number): Promise<VersionContent> => ({ version: ver(n), content: `line ${n}\n` })

/** A ResizeObserver whose reported width the test sets; every observer hears each change. */
let observers: Array<{ cb: ResizeObserverCallback; self: ResizeObserver }> = []
let currentWidth = 1200
function setWidth(width: number) {
  currentWidth = width
  act(() => {
    for (const o of observers) o.cb([{ contentRect: { width } } as ResizeObserverEntry], o.self)
  })
}

beforeEach(() => {
  diffProps.mockClear()
  window.localStorage.clear()
  observers = []
  currentWidth = 1200
  vi.stubGlobal('ResizeObserver', class {
    cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) { this.cb = cb }
    observe() {
      observers.push({ cb: this.cb, self: this as unknown as ResizeObserver })
      this.cb([{ contentRect: { width: currentWidth } } as ResizeObserverEntry], this as unknown as ResizeObserver)
    }
    disconnect() { observers = observers.filter((o) => o.cb !== this.cb) }
    unobserve() {}
  })
})
afterEach(() => vi.unstubAllGlobals())

const renderCompare = () => render(
  <VersionCompare versions={versions} initialFrom={1} initialTo={2} readVersion={read}
    contentType="text/markdown" onOpenVersion={() => {}} />,
)
const lastOptions = () => (diffProps.mock.calls.at(-1)![0] as { options: Record<string, unknown> }).options

describe('VersionCompare layout honours the choice', () => {
  it('draws two columns in a compare area narrower than Monaco\'s 900px fallback', async () => {
    currentWidth = 740 // the compare area beside the version list on a laptop
    renderCompare()
    await screen.findByTestId('diff-editor')
    expect(lastOptions().renderSideBySide).toBe(true)
    expect(lastOptions().useInlineViewWhenSpaceIsLimited).toBe(false)
    expect(screen.getByRole('button', { name: 'Side by side' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('below the minimum width shows Inline as what is drawn and disables Side by side', async () => {
    currentWidth = SIDE_BY_SIDE_MIN_WIDTH - 1
    renderCompare()
    await screen.findByTestId('diff-editor')
    expect(lastOptions().renderSideBySide).toBe(false)
    const sideBySide = screen.getByRole('button', { name: 'Side by side' })
    expect(sideBySide).toBeDisabled()
    expect(sideBySide).toHaveAttribute('aria-pressed', 'false')
    expect(sideBySide).toHaveAttribute('title', 'Side by side needs a wider window')
    expect(screen.getByRole('button', { name: 'Inline' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps the saved choice: widening the window brings two columns back', async () => {
    currentWidth = 400
    renderCompare()
    await screen.findByTestId('diff-editor')
    expect(lastOptions().renderSideBySide).toBe(false)

    setWidth(1000)
    expect(lastOptions().renderSideBySide).toBe(true)
    expect(screen.getByRole('button', { name: 'Side by side' })).toBeEnabled()
  })

  it('an explicit Inline choice stays Inline when there is room', async () => {
    renderCompare()
    await screen.findByTestId('diff-editor')
    await userEvent.click(screen.getByRole('button', { name: 'Inline' }))
    expect(lastOptions().renderSideBySide).toBe(false)
    expect(screen.getByRole('button', { name: 'Inline' })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('VersionCompare with the layout chosen by its host', () => {
  const renderControlled = (layout: 'side-by-side' | 'inline', onRoomChange = vi.fn()) => render(
    <VersionCompare versions={versions} initialFrom={1} initialTo={2} readVersion={read} hideControls
      layout={layout} onRoomChange={onRoomChange} contentType="text/markdown" onOpenVersion={() => {}} />,
  )

  it('draws no layout buttons of its own, and follows the layout it is given', async () => {
    renderControlled('inline')
    await screen.findByTestId('diff-editor')
    expect(screen.queryByRole('button', { name: 'Side by side' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Inline' })).not.toBeInTheDocument()
    expect(lastOptions().renderSideBySide).toBe(false)
  })

  it('still falls back to inline below the minimum width, and tells the host there is no room', async () => {
    currentWidth = SIDE_BY_SIDE_MIN_WIDTH - 1
    const onRoomChange = vi.fn()
    renderControlled('side-by-side', onRoomChange)
    await screen.findByTestId('diff-editor')
    expect(lastOptions().renderSideBySide).toBe(false)
    expect(onRoomChange).toHaveBeenLastCalledWith(false)

    setWidth(1000)
    expect(lastOptions().renderSideBySide).toBe(true)
    expect(onRoomChange).toHaveBeenLastCalledWith(true)
  })
})
