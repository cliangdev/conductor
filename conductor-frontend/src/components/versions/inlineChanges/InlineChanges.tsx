'use client'
import { useEffect, useMemo, useRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { VersionContent } from '@/lib/document-versions-api'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { HTML_FRAME_SANDBOX, prepareHtmlDocument } from '@/components/markdown/htmlDocument'
import { diffHtml, CHANGE_ATTR } from './htmlDiff'

export interface InlineChangesProps {
  /** The version before `current`; null when `current` is the first version (then it renders unmarked, count 0). */
  previous: VersionContent | null
  current: VersionContent
  kind: 'markdown' | 'html'
  /** Directory relative links in markdown resolve against (a wiki page's folder), as the plain render does. */
  basePath?: string
  /** 0-based index of the change to scroll into view and outline; undefined = none. */
  activeChange?: number
  /** Called after diffing with the number of change runs (an insertion or a deletion run each counts 1); -1 when skipped as too large. */
  onCount?: (count: number) => void
}

export const SCROLL_TO_CHANGE = 'conductor:scroll-to-change'

const FRAME_STYLE = `<style>ins{background:rgba(34,160,90,.18);text-decoration:none}del,[data-cdr-change-block]{background:rgba(220,60,60,.16);text-decoration:line-through}[${CHANGE_ATTR}][data-active]{outline:2px solid #3b82f6;outline-offset:1px}</style>`

// Runs inside the sandboxed frame: outlines and scrolls to the change the parent names.
const FRAME_SCRIPT = `window.addEventListener('message',function(e){var d=e.data;if(e.source!==window.parent||!d||d.type!=='${SCROLL_TO_CHANGE}')return;var olds=document.querySelectorAll('[${CHANGE_ATTR}][data-active]');for(var i=0;i<olds.length;i++)olds[i].removeAttribute('data-active');var els=document.querySelectorAll('[${CHANGE_ATTR}="'+Number(d.index)+'"]');for(var j=0;j<els.length;j++)els[j].setAttribute('data-active','');if(els[0])els[0].scrollIntoView({block:'center'});});`

const MARKDOWN_CLASSES = [
  '[&_ins]:bg-suggest-ins [&_ins]:no-underline',
  '[&_del]:bg-suggest-del [&_del]:line-through',
  '[&_[data-cdr-change-block]]:bg-suggest-del [&_[data-cdr-change-block]]:line-through',
  '[&_[data-active]]:outline [&_[data-active]]:outline-2 [&_[data-active]]:outline-primary',
].join(' ')

export const markdownToHtml = (content: string, basePath?: string) => renderToStaticMarkup(<MarkdownRenderer content={content} basePath={basePath} />)

type Computed = { html: string; changes: number; skipped: false } | { skipped: true }

function useDiff(props: InlineChangesProps): Computed | null {
  const { previous, current, kind, basePath } = props
  const prevContent = previous?.content
  const curContent = current.content
  return useMemo(() => {
    if (prevContent === undefined) return null
    const prep = (c: string) => (kind === 'markdown' ? markdownToHtml(c, basePath) : c)
    const result = diffHtml(prep(prevContent), prep(curContent))
    return 'skipped' in result ? { skipped: true } : { ...result, skipped: false }
  }, [prevContent, curContent, kind, basePath])
}

export function InlineChanges(props: InlineChangesProps) {
  const { current, kind, activeChange, onCount, basePath } = props
  const diff = useDiff(props)
  const count = diff === null ? 0 : diff.skipped ? -1 : diff.changes
  const onCountRef = useRef(onCount)
  useEffect(() => { onCountRef.current = onCount })
  useEffect(() => { onCountRef.current?.(count) }, [count, current.content, current.version.number])

  const marked = diff !== null && !diff.skipped
  const note = diff?.skipped ? (
    <p className="mb-2 text-xs text-muted-foreground">Too large to highlight changes. Use Source to compare.</p>
  ) : null

  if (kind === 'html') {
    return (
      <>
        {note}
        <ChangesFrame
          html={marked ? diff.html : current.content}
          marked={marked}
          activeChange={activeChange}
          title={`Version ${current.version.number}${marked ? ' with changes' : ''}`}
        />
      </>
    )
  }
  return (
    <>
      {note}
      {marked ? <MarkdownChanges html={diff.html} activeChange={activeChange} /> : <MarkdownRenderer content={current.content} basePath={basePath} />}
    </>
  )
}

function MarkdownChanges({ html, activeChange }: { html: string; activeChange?: number }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = ref.current
    if (!root) return
    root.querySelectorAll('[data-active]').forEach((n) => n.removeAttribute('data-active'))
    if (activeChange === undefined) return
    const els = root.querySelectorAll(`[${CHANGE_ATTR}="${Math.trunc(activeChange)}"]`)
    els.forEach((n) => n.setAttribute('data-active', ''))
    els[0]?.scrollIntoView?.({ block: 'center' })
  }, [html, activeChange])
  // Safe to insert: `html` is react-dom's escaped output for markdown, which has no raw-HTML plugin (no
  // rehype-raw), so author markup never reaches it; the only elements diffHtml adds are <ins>/<del>.
  return (
    <div
      ref={ref}
      data-testid="inline-changes"
      className={`prose prose-sm dark:prose-invert max-w-none break-words ${MARKDOWN_CLASSES}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

function ChangesFrame({ html, marked, activeChange, title }: {
  html: string; marked: boolean; activeChange?: number; title: string
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const srcDoc = useMemo(
    () => prepareHtmlDocument(html, { bridge: marked ? FRAME_SCRIPT : '' }) + (marked ? FRAME_STYLE : ''),
    [html, marked],
  )
  const post = () => {
    if (activeChange === undefined) return
    frame.current?.contentWindow?.postMessage({ type: SCROLL_TO_CHANGE, index: activeChange }, '*')
  }
  useEffect(post, [activeChange, srcDoc])
  return (
    <iframe
      ref={frame}
      srcDoc={srcDoc}
      sandbox={HTML_FRAME_SANDBOX}
      onLoad={post}
      className="h-[70vh] w-full rounded-lg border border-border"
      title={title}
    />
  )
}
