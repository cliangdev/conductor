'use client'

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { ChevronDownIcon, ChevronRightIcon, MessageSquarePlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CommentComposer } from './CommentComposer'

/** Why a comment sits under "Whole document" when it was written on some text. */
export function unplacedNote(quoted: string | null | undefined): ReactNode {
  const text = (quoted ?? '').trim()
  if (!text) return "Was on text that isn't in this version."
  const shown = text.length > 80 ? `${text.slice(0, 80)}…` : text
  return (
    <>
      Was on <s className="text-foreground-subtle">&ldquo;{shown}&rdquo;</s> &mdash; that text isn&rsquo;t in this
      version.
    </>
  )
}

/** The note for an older comment made on a source line, in a document that has no lines to point at. */
export function legacyLineNote(lineNumber: number | undefined): ReactNode {
  return lineNumber ? `Was on line ${lineNumber}, before this document was shown as a page.` : 'Was on a line of an earlier version.'
}

/** How tall the fade at a cut edge of the list is (px). */
const FADE = 24

interface Props {
  /** The cards: comments about the document as a whole, and the ones whose text can't be found. */
  children?: ReactNode
  /** How many cards there are, shown beside the heading. */
  count?: number
  /** The focused thread, when it is one of these cards: the section opens and scrolls it into view. */
  activeId?: string | null
  /** Adds a comment with no anchor. Omit to hide the "Comment on whole document" button. */
  onCreate?: (content: string) => Promise<void> | void
  className?: string
}

/**
 * The top of the rail: comments about the document as a whole, and a way to add one. The cards scroll
 * in a box of their own, so the cards lined up with the text below always keep their room, and the
 * heading folds the box away.
 */
export function WholeDocumentSection({ children, count, activeId, onCreate, className }: Props) {
  const [composing, setComposing] = useState(false)
  const [open, setOpen] = useState(true)
  const listRef = useRef<HTMLDivElement>(null)
  const empty = !children || (Array.isArray(children) && children.length === 0)

  // The list scrolls in its own box. Its cut edges fade, so a card running past one reads as "more
  // below / above", never as a card hidden behind the next thing.
  const [edges, setEdges] = useState({ above: false, below: false })
  const measureEdges = useCallback(() => {
    const el = listRef.current
    if (!el) return
    const above = el.scrollTop > 1
    const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1
    setEdges((e) => (e.above === above && e.below === below ? e : { above, below }))
  }, [])
  useEffect(() => {
    const el = listRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    measureEdges()
    const ro = new ResizeObserver(measureEdges)
    ro.observe(el)
    for (const child of Array.from(el.children)) ro.observe(child)
    return () => ro.disconnect()
  }, [open, children, composing, measureEdges])
  const fade = `linear-gradient(to bottom, ${edges.above ? `transparent, black ${FADE}px` : 'black'}, ${
    edges.below ? `black calc(100% - ${FADE}px), transparent` : 'black'
  })`
  const listStyle: CSSProperties | undefined =
    edges.above || edges.below ? { maskImage: fade, WebkitMaskImage: fade } : undefined

  // Stepping to one of these threads (‹ › or j / k) opens the section and scrolls its card into view,
  // once per thread, so folding the section again afterwards sticks.
  const revealed = useRef<string | null>(null)
  useEffect(() => {
    if (!activeId) {
      revealed.current = null
      return
    }
    if (revealed.current === activeId) return
    if (!open) {
      setOpen(true)
      return
    }
    revealed.current = activeId
    const cards = listRef.current?.querySelectorAll<HTMLElement>('[data-comment-id]') ?? []
    Array.from(cards)
      .find((el) => el.dataset.commentId === activeId)
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [activeId, open])

  return (
    <section aria-label="Whole document" className={className}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            className="-ml-1 inline-flex items-center gap-1 whitespace-nowrap rounded px-1 uppercase hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {open ? <ChevronDownIcon className="h-3.5 w-3.5" /> : <ChevronRightIcon className="h-3.5 w-3.5" />}
            Whole document{count ? ` · ${count}` : ''}
          </button>
        </h3>
        {onCreate && !composing && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 px-2 text-xs"
            aria-label="Comment on whole document"
            onClick={() => {
              setOpen(true)
              setComposing(true)
            }}
          >
            <MessageSquarePlusIcon className="mr-1.5 h-3.5 w-3.5" />
            Comment
          </Button>
        )}
      </div>
      {open && (
        <div
          ref={listRef}
          data-testid="whole-document-list"
          onScroll={measureEdges}
          style={listStyle}
          className="max-h-64 space-y-2 overflow-y-auto overscroll-contain"
        >
          {composing && onCreate && (
            <div className="rounded-lg border border-primary bg-card p-3 shadow-md">
              <CommentComposer
                autoFocus
                label="Comment on whole document"
                placeholder="Comment on the whole document…"
                onCancel={() => setComposing(false)}
                onSubmit={async (text) => {
                  await onCreate(text)
                  setComposing(false)
                }}
              />
            </div>
          )}
          {children}
          {empty && !composing && (
            <p className="text-xs text-muted-foreground">Nothing yet. Select text to comment on it.</p>
          )}
        </div>
      )}
    </section>
  )
}
