import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'
import { VersionCompare } from './VersionCompare'
import { countLineChanges } from './lineDiff'
import { contentTypeFromFilename, isDiffableType } from './compareGuard'

const diffProps = vi.fn()
// Monaco's own result for "two" -> "TWO" plus "five" and "six" added after line 4.
const monacoChanges = [
  { originalStartLineNumber: 2, originalEndLineNumber: 2, modifiedStartLineNumber: 2, modifiedEndLineNumber: 2 },
  { originalStartLineNumber: 4, originalEndLineNumber: 0, modifiedStartLineNumber: 5, modifiedEndLineNumber: 6 },
]
vi.mock('@monaco-editor/react', async () => {
  const React = await import('react')
  return {
    DiffEditor: (props: Record<string, unknown>) => {
      diffProps(props)
      React.useEffect(() => {
        const onMount = props.onMount as (e: unknown) => void
        onMount({ getLineChanges: () => monacoChanges, onDidUpdateDiff: () => ({ dispose: () => {} }) })
      }, [])
      return <div data-testid="diff-editor" />
    },
  }
})
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

const MB = 1024 * 1024
const ver = (number: number, sizeBytes: number, extra: Partial<VersionSummary> = {}): VersionSummary => ({
  number, sizeBytes, contentHash: `hash${number}abcdefabcdef`, author: { label: 'A' }, source: 'web',
  createdAt: '2026-12-01T12:00:00Z', ...extra,
})
const versions = [ver(9, 40), ver(3, 30), ver(2, 30)]
const bodies: Record<number, string> = {
  3: 'one\ntwo\nthree\nfour\n',
  9: 'one\nTWO\nthree\nfour\nfive\nsix\n',
}
const reader = () => vi.fn(async (n: number): Promise<VersionContent> => ({ version: ver(n, 1), content: bodies[n] ?? '' }))

function setup(opts: { versions?: VersionSummary[]; read?: ReturnType<typeof reader>; contentType?: string } = {}) {
  const read = opts.read ?? reader()
  const onOpenVersion = vi.fn()
  render(<VersionCompare versions={opts.versions ?? versions} initialFrom={3} initialTo={9}
    readVersion={read} contentType={opts.contentType ?? 'text/markdown'} onOpenVersion={onOpenVersion} />)
  return { read, onOpenVersion }
}

beforeEach(() => { diffProps.mockClear(); window.localStorage.clear() })

describe('countLineChanges', () => {
  it('totals Monaco line changes, treating an end line of 0 as no lines on that side', () => {
    expect(countLineChanges(monacoChanges)).toEqual({ added: 3, removed: 1 })
    expect(countLineChanges(null)).toEqual({ added: 0, removed: 0 })
  })
})

describe('contentTypeFromFilename', () => {
  it.each([['a.md', 'text/markdown'], ['a.json', 'application/json'], ['a.htm', 'text/html'], ['a.csv', 'text/plain'],
    ['a.docx', 'application/octet-stream'], ['a.zip', 'application/octet-stream'], ['README', 'application/octet-stream']])(
    '%s -> %s', (name, type) => { expect(contentTypeFromFilename(name)).toBe(type) })
  it('a docx is not diffed', () => { expect(isDiffableType(contentTypeFromFilename('a.docx'))).toBe(false) })
})

describe('VersionCompare', () => {
  it('TP-21 passes both versions to the word-level diff editor and shows +N −M lines', async () => {
    setup()
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument()
    const props = diffProps.mock.calls.at(-1)![0]
    expect(props.original).toBe(bodies[3])
    expect(props.modified).toBe(bodies[9])
    expect(props.options.ignoreTrimWhitespace).toBe(false)
    expect(props.options.readOnly).toBe(true)
    expect(props.options.maxComputationTime).toBe(5000)
    expect(await screen.findByText('+3 −1 lines')).toBeInTheDocument()
  })

  it('TP-22 switching layout redraws and is kept after a reload', async () => {
    const first = render(<VersionCompare versions={versions} initialFrom={3} initialTo={9}
      readVersion={reader()} contentType="text/markdown" onOpenVersion={() => {}} />)
    await screen.findByTestId('diff-editor')
    expect(diffProps.mock.calls.at(-1)![0].options.renderSideBySide).toBe(true)

    await userEvent.click(screen.getByRole('button', { name: 'Inline' }))
    expect(diffProps.mock.calls.at(-1)![0].options.renderSideBySide).toBe(false)
    expect(screen.getByRole('button', { name: 'Inline' })).toHaveAttribute('aria-pressed', 'true')

    first.unmount()
    diffProps.mockClear()
    render(<VersionCompare versions={versions} initialFrom={3} initialTo={9}
      readVersion={reader()} contentType="text/markdown" onOpenVersion={() => {}} />)
    await screen.findByTestId('diff-editor')
    expect(diffProps.mock.calls.at(-1)![0].options.renderSideBySide).toBe(false)
  })

  it('TP-22 still works when storage is blocked', async () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    setup()
    await screen.findByTestId('diff-editor')
    await userEvent.click(screen.getByRole('button', { name: 'Inline' }))
    expect(diffProps.mock.calls.at(-1)![0].options.renderSideBySide).toBe(false)
    spy.mockRestore()
  })

  it('TP-24 identical versions say No differences and draw no diff', async () => {
    bodies[3] = bodies[9] = 'same\n'
    try {
      setup()
      expect(await screen.findByText('No differences')).toBeInTheDocument()
      expect(screen.queryByTestId('diff-editor')).not.toBeInTheDocument()
      expect(screen.queryByLabelText('Lines changed')).not.toBeInTheDocument()
    } finally {
      bodies[3] = 'one\ntwo\nthree\nfour\n'
      bodies[9] = 'one\nTWO\nthree\nfour\nfive\nsix\n'
    }
  })

  it('TP-25 either version over 2 MB: nothing is fetched or diffed, each version is linked', async () => {
    const { read, onOpenVersion } = setup({ versions: [ver(9, 40), ver(3, 2 * MB + 1)] })
    expect(await screen.findByText('Too large to compare')).toBeInTheDocument()
    expect(read).not.toHaveBeenCalled()
    expect(screen.queryByTestId('diff-editor')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Open version 3' }))
    expect(onOpenVersion).toHaveBeenCalledWith(3)
    expect(screen.getByRole('button', { name: 'Open version 9' })).toBeInTheDocument()
  })

  it('TP-25 a version of unknown size that reads over 2 MB is not diffed', async () => {
    const huge = 'x'.repeat(2 * MB + 1)
    const read = vi.fn(async (n: number) => ({ version: ver(n, 1), content: n === 3 ? huge : 'small' }))
    setup({ versions: [ver(9, 40), ver(3, 0, { sizeBytes: null })], read })
    expect(await screen.findByText('Too large to compare')).toBeInTheDocument()
    expect(screen.queryByTestId('diff-editor')).not.toBeInTheDocument()
  })

  it('TP-25 a document that is not text shows size and hash with links, and is not fetched', async () => {
    const { read } = setup({ contentType: 'application/pdf' })
    const box = (await screen.findByText('Can’t compare this kind of file')).closest('div')!
    expect(read).not.toHaveBeenCalled()
    expect(within(box).getByText(/30 B · hash hash3abcdefa/)).toBeInTheDocument()
    expect(within(box).getByRole('button', { name: 'Open version 9' })).toBeInTheDocument()
  })

  it('offers Rendered disabled and a picker for each side', async () => {
    setup()
    await screen.findByTestId('diff-editor')
    expect(screen.getByRole('button', { name: 'Rendered' })).toBeDisabled()
    await userEvent.selectOptions(screen.getByLabelText('From version'), '2')
    expect(await screen.findByTestId('diff-editor')).toBeInTheDocument()
  })
})
