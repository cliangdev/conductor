'use client'

import dynamic from 'next/dynamic'
import { useEffect, useRef, useState } from 'react'
import { useTheme } from 'next-themes'
import { apiErrorMessage } from '@/lib/api'
import type { VersionContent, VersionSummary } from '@/lib/document-versions-api'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Select } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { MAX_COMPARE_BYTES, isRenderableType, isDiffableType, readDiffLayout, saveDiffLayout, utf8Size, type DiffLayout } from './compareGuard'
import { countLineChanges, type LineChange, type LineDiffCount } from './lineDiff'

const DiffEditor = dynamic(() => import('@monaco-editor/react').then((m) => m.DiffEditor), {
  ssr: false,
  loading: () => <div className="p-4 text-sm text-foreground-subtle">Loading diff…</div>,
})

export interface VersionCompareProps {
  versions: VersionSummary[]
  /** The older side to start with; the newer side starts as the current version. */
  initialFrom: number
  initialTo: number
  readVersion: (number: number) => Promise<VersionContent>
  /** Draws one version the way the document viewer does; with it, HTML and markdown can be compared rendered. */
  renderVersion?: (read: VersionContent) => React.ReactNode
  contentType?: string | null
  /** Opens one version on its own (the link shown when no diff is drawn). */
  onOpenVersion: (number: number) => void
  /** Which view to open in (a shared link carries it); the layout stays a per-browser preference. */
  initialMode?: 'source' | 'rendered'
  /** Called with the two versions and the view whenever one of them changes, including once on mount. */
  onChange?: (state: { from: number; to: number; mode: 'source' | 'rendered' }) => void
  /** Embedded in history mode: no From/To pickers and no Rendered/Source switch (the host owns both), source diff only. */
  hideControls?: boolean
  /**
   * The diff layout, chosen by the host (history mode's View menu). When given, this component draws no Side by
   * side / Inline buttons of its own, and still falls back to inline when the area is too narrow for two columns.
   */
  layout?: DiffLayout
  /** Reports whether the area is wide enough for two columns, so the host can disable Side by side with a reason. */
  onRoomChange?: (roomForTwo: boolean) => void
}

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'skipped'; reason: 'size' | 'type' }
  | { kind: 'ready'; from: string; to: string; fromRead: VersionContent; toRead: VersionContent }

/**
 * The narrowest compare area that still gets two columns. Monaco's own fallback (900px) almost always fired beside
 * the version list, silently drawing Inline while the toggle said Side by side; below this width the toggle says so.
 */
export const SIDE_BY_SIDE_MIN_WIDTH = 600

const sizeLabel = (bytes?: number | null) =>
  bytes == null ? 'size unknown' : bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

/** Compares two versions of a document as a source diff; nothing over 2 MB, and nothing that is not text, is diffed. */
export function VersionCompare({
  versions, initialFrom, initialTo, readVersion, renderVersion, contentType, onOpenVersion, initialMode, onChange, hideControls,
  layout: controlledLayout, onRoomChange,
}: VersionCompareProps) {
  const { resolvedTheme } = useTheme()
  const [from, setFrom] = useState(initialFrom)
  const [to, setTo] = useState(initialTo)
  const [mode, setMode] = useState<'source' | 'rendered'>(initialMode ?? 'source')
  const [ownLayout, setLayout] = useState<DiffLayout>('side-by-side')
  const layout = controlledLayout ?? ownLayout
  const [state, setState] = useState<State>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [counts, setCounts] = useState<LineDiffCount | null>(null)
  const unsubscribe = useRef<(() => void) | null>(null)
  // The compare area's width; null until measured (and where ResizeObserver is missing), which keeps the choice.
  const [width, setWidth] = useState<number | null>(null)
  const sectionRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = sectionRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w != null) setWidth(w)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const roomForTwo = width == null || width >= SIDE_BY_SIDE_MIN_WIDTH
  const roomChanged = useRef(onRoomChange)
  useEffect(() => { roomChanged.current = onRoomChange })
  useEffect(() => roomChanged.current?.(roomForTwo), [roomForTwo])
  // What is actually drawn: the saved choice, unless there is no room for two columns.
  const shownLayout: DiffLayout = layout === 'side-by-side' && !roomForTwo ? 'inline' : layout

  const changed = useRef(onChange)
  useEffect(() => { changed.current = onChange })
  useEffect(() => changed.current?.({ from, to, mode }), [from, to, mode])

  // Read after mount so the server and first client render agree.
  useEffect(() => setLayout(readDiffLayout()), [])

  const summary = (n: number) => versions.find((v) => v.number === n)
  const fromSummary = summary(from)
  const toSummary = summary(to)

  // Only these fields decide the fetch; loading another history page must not re-read or remount the diff.
  const fromKey = `${fromSummary?.number}|${fromSummary?.contentHash}|${fromSummary?.sizeBytes}`
  const toKey = `${toSummary?.number}|${toSummary?.contentHash}|${toSummary?.sizeBytes}`
  const fromSize = fromSummary?.sizeBytes
  const toSize = toSummary?.sizeBytes

  useEffect(() => {
    let live = true
    if (!isDiffableType(contentType)) { setState({ kind: 'skipped', reason: 'type' }); return }
    // Sizes come with the list, so an oversize pair is refused before either body is fetched.
    if ((fromSize ?? 0) > MAX_COMPARE_BYTES || (toSize ?? 0) > MAX_COMPARE_BYTES) {
      setState({ kind: 'skipped', reason: 'size' }); return
    }
    setState({ kind: 'loading' })
    setCounts(null)
    Promise.all([readVersion(from), readVersion(to)])
      .then(([x, y]) => {
        if (!live) return
        // A version made before sizes were measured is checked once read.
        if (utf8Size(x.content) > MAX_COMPARE_BYTES || utf8Size(y.content) > MAX_COMPARE_BYTES) {
          setState({ kind: 'skipped', reason: 'size' })
        } else {
          setState({ kind: 'ready', from: x.content, to: y.content, fromRead: x, toRead: y })
        }
      })
      .catch((err) => live && setState({ kind: 'error', message: apiErrorMessage(err, 'Couldn’t load these versions.') }))
    return () => { live = false }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, fromKey, toKey, fromSize, toSize, readVersion, contentType, attempt])

  useEffect(() => () => unsubscribe.current?.(), [])

  function chooseLayout(next: DiffLayout) {
    setLayout(next)
    saveDiffLayout(next)
  }

  function onDiffMount(editor: {
    getLineChanges: () => readonly LineChange[] | null
    onDidUpdateDiff: (listener: () => void) => { dispose: () => void }
  }) {
    unsubscribe.current?.()
    const read = () => { if (editor.getLineChanges()) setCounts(countLineChanges(editor.getLineChanges())) }
    read()
    const sub = editor.onDidUpdateDiff(read)
    unsubscribe.current = () => sub.dispose()
  }
  const canRender = !!renderVersion && isRenderableType(contentType)
  const rendered = mode === 'rendered' && canRender && !hideControls
  const identical = state.kind === 'ready' && state.from === state.to

  const picker = (label: string, value: number, set: (n: number) => void) => (
    <label className="flex items-center gap-1.5 text-xs text-foreground-subtle">
      {label}
      <Select aria-label={label} value={value} onChange={(e) => set(Number(e.target.value))} className="w-36">
        {versions.map((v) => <option key={v.number} value={v.number}>v{v.number}{v.name ? ` · ${v.name}` : ''}</option>)}
      </Select>
    </label>
  )

  const link = (n: number, s?: VersionSummary) => (
    <li key={n} className="text-sm">
      <Button variant="link" size="sm" className="h-auto p-0" onClick={() => onOpenVersion(n)}
        aria-label={`Open version ${n}`}>Open version {n}</Button>
      <span className="text-foreground-subtle"> · {sizeLabel(s?.sizeBytes)}
        {s?.contentHash ? ` · hash ${s.contentHash.slice(0, 12)}` : ''}</span>
    </li>
  )

  const layoutButton = (value: DiffLayout, text: string) => {
    const tooNarrow = value === 'side-by-side' && !roomForTwo
    return (
      <Button size="sm" variant={shownLayout === value ? 'default' : 'outline'} className="h-7 px-2 text-xs"
        aria-pressed={shownLayout === value} disabled={tooNarrow}
        title={tooNarrow ? 'Side by side needs a wider window' : undefined}
        onClick={() => chooseLayout(value)}>{text}</Button>
    )
  }

  return (
    <section ref={sectionRef} aria-label="Compare versions" className="min-w-0 flex-1">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {!hideControls && picker('From version', from, setFrom)}
        {!hideControls && picker('To version', to, setTo)}
        {!hideControls && <div role="group" aria-label="Compare mode" className="flex gap-1.5">
          <Button size="sm" variant={rendered ? 'outline' : 'default'} className="h-7 px-2 text-xs"
            aria-pressed={!rendered} onClick={() => setMode('source')}>Source</Button>
          <Button size="sm" variant={rendered ? 'default' : 'outline'} className="h-7 px-2 text-xs"
            disabled={!canRender} aria-pressed={rendered} onClick={() => setMode('rendered')}
            title={canRender ? undefined : 'Rendered view is only available for HTML and markdown'}>Rendered</Button>
        </div>}
        {!rendered && controlledLayout === undefined && (
          <div role="group" aria-label="Diff layout" className="flex gap-1.5">
            {layoutButton('side-by-side', 'Side by side')}
            {layoutButton('inline', 'Inline')}
          </div>
        )}
        {state.kind === 'ready' && !identical && !rendered && (
          <span className="ml-auto text-xs font-semibold text-foreground" aria-label="Lines changed">
            {counts ? `+${counts.added} −${counts.removed} lines` : 'Comparing…'}
          </span>
        )}
      </div>
      {state.kind === 'loading' && (
        <div className="space-y-3" aria-busy="true" aria-label="Loading versions">
          <Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" />
        </div>
      )}
      {state.kind === 'error' && (
        <Alert variant="warning">
          <div className="flex items-center justify-between gap-3">
            <span>{state.message}</span>
            <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
          </div>
        </Alert>
      )}
      {state.kind === 'skipped' && (
        <div className="rounded-lg border border-border p-4">
          <h3 className="text-sm font-semibold text-foreground">
            {state.reason === 'size' ? 'Too large to compare' : 'Can’t compare this kind of file'}
          </h3>
          <p className="mt-1 text-xs text-foreground-subtle">
            {state.reason === 'size'
              ? 'One of these versions is over 2 MB, so no diff is computed. Open each one instead.'
              : 'This isn’t a text document, so no diff is computed. Open each version instead.'}
          </p>
          <ul className="mt-2 space-y-1">{link(from, fromSummary)}{link(to, toSummary)}</ul>
        </div>
      )}
      {identical && !rendered && (
        <div className="rounded-lg border border-border p-4">
          <h3 className="text-sm font-semibold text-foreground">No differences</h3>
          <p className="mt-1 text-xs text-foreground-subtle">Version {from} and version {to} have identical content.</p>
        </div>
      )}
      {state.kind === 'ready' && rendered && renderVersion && (
        // Stacked under 768px; read-only, nothing here can anchor a comment.
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="rendered-compare">
          {([['From', from, state.fromRead], ['To', to, state.toRead]] as const).map(([label, n, read]) => (
            <div key={label} className="min-w-0">
              <h3 className="mb-1 text-xs font-semibold text-foreground-subtle">{label} · version {n}</h3>
              {renderVersion(read)}
            </div>
          ))}
        </div>
      )}
      {state.kind === 'ready' && !identical && !rendered && (
        <div className="h-[70vh] overflow-hidden rounded-lg border border-border">
          <DiffEditor
            height="100%"
            original={state.from}
            modified={state.to}
            onMount={onDiffMount}
            language="plaintext"
            theme={resolvedTheme === 'light' ? 'vs' : 'vs-dark'}
            options={{
              readOnly: true,
              originalEditable: false,
              renderSideBySide: shownLayout === 'side-by-side',
              renderIndicators: true,
              ignoreTrimWhitespace: false,
              maxComputationTime: 5000,
              diffWordWrap: 'on',
              wordWrap: 'on',
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              fontSize: 13,
              // The width check above decides (and the toggle shows it); Monaco's own 900px fallback stays off.
              useInlineViewWhenSpaceIsLimited: false,
            }}
          />
        </div>
      )}
    </section>
  )
}
