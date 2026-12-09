'use client'

// The GitHub-style batch review bar (COND-22): sticky at the bottom of the Work Item detail view
// while a reviewer is "in review mode". Comments drafted via CommentableDocument during this window
// are held client-side (see WorkItemDetailView's pending-comment state) — this bar is where the
// reviewer finally posts them, together with one verdict and an optional summary.

import { useEffect, useRef, useState } from 'react'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { registerPinnedBar } from '@/lib/pinnedBars'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { ReviewOutcome } from '@/types/workItem'
import type { Verdict } from '@/components/reviews/verdict'

const VERDICT_OPTIONS: { value: Verdict; label: string; outcome: ReviewOutcome }[] = [
  { value: 'COMMENTED', label: 'Comment', outcome: 'comment' },
  { value: 'CHANGES_REQUESTED', label: 'Request changes', outcome: 'request_changes' },
  { value: 'APPROVED', label: 'Approve', outcome: 'approve' },
]

/** Thrown by an `onSubmit` to give the bar a specific, user-facing reason to show with its Retry. */
export class ReviewSubmitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReviewSubmitError'
  }
}

export function ReviewBar({
  pendingCount,
  reviewOutcomes,
  submitting,
  onSubmit,
  onCancel,
  commentable = true,
}: {
  pendingCount: number
  /**
   * Whether this item has documents to leave line comments on. A Post has a caption and media, not a
   * document, so counting "pending comments" there names something the reviewer cannot do; the bar
   * says what they can do instead.
   */
  commentable?: boolean
  /** The review-gated transition's allowed outcomes (from the Workflow). Only those verdicts are
   * offered; when absent or empty (no review gate on the current status), the bar renders nothing —
   * it never falls back to offering all three. */
  reviewOutcomes?: ReviewOutcome[]
  submitting: boolean
  /** May return a promise; a rejection shows an inline Retry and keeps the note. */
  onSubmit: (verdict: Verdict, summary: string) => void | Promise<unknown>
  onCancel: () => void
}) {
  const verdictOptions = (reviewOutcomes ?? []).length
    ? VERDICT_OPTIONS.filter((o) => reviewOutcomes!.includes(o.outcome))
    : []
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [summary, setSummary] = useState('')
  // Tracks which verdict button was clicked so only that one switches to "Submitting…" — the other
  // two stay labeled (just disabled) instead of all three going ambiguously blank/busy at once.
  const [clickedVerdict, setClickedVerdict] = useState<Verdict | null>(null)
  // Set when "Request changes" was pressed with nothing written: the author has to be told what to
  // change, so the summary opens and the verdict waits for it.
  const [needsReason, setNeedsReason] = useState(false)

  const isDesktop = useIsDesktop()
  // Phones only: a verdict waits for a second tap so a thumb brushing the pinned bar cannot send it.
  const [confirming, setConfirming] = useState<Verdict | null>(null)
  const [failedVerdict, setFailedVerdict] = useState<Verdict | null>(null)
  const [failureReason, setFailureReason] = useState<string | null>(null)
  const [recorded, setRecorded] = useState<Verdict | null>(null)

  const barRef = useRef<HTMLDivElement>(null)

  // Publishes the bar's height (--review-bar-h) so overlays and the document pane keep clear of it. It is
  // sticky, in flow, so the page needs no padding for it.
  useEffect(() => {
    const el = barRef.current
    if (!el) return
    const bar = registerPinnedBar({ fixed: false })
    const publish = () => bar.update(Math.ceil(el.getBoundingClientRect().height))
    publish()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish)
    ro?.observe(el)
    return () => {
      ro?.disconnect()
      bar.release()
    }
  }, [])

  // The bar only mounts once review mode starts (see WorkItemDetailView) — move focus into it right
  // away so a keyboard user isn't left wherever they were when the sticky bar appeared underneath them.
  useEffect(() => {
    barRef.current?.focus()
  }, [])

  async function send(verdict: Verdict) {
    setClickedVerdict(verdict)
    setConfirming(null)
    setFailedVerdict(null)
    setFailureReason(null)
    try {
      await onSubmit(verdict, summary)
      if (!isDesktop) setRecorded(verdict)
    } catch (err) {
      setFailureReason(err instanceof ReviewSubmitError && err.message.trim() ? err.message : null)
      setFailedVerdict(verdict)
    }
  }

  function handleSubmit(verdict: Verdict) {
    if (verdict === 'CHANGES_REQUESTED' && summary.trim().length === 0) {
      setSummaryOpen(true)
      setNeedsReason(true)
      return
    }
    if (!isDesktop && confirming !== verdict) {
      setConfirming(verdict)
      return
    }
    void send(verdict)
  }

  // No review-gated transition (or one with no allowed outcomes) means there's nothing valid to
  // submit — render nothing rather than falling back to offering all three verdicts, which could
  // let a reviewer "approve" a status that was never gated on review in the first place.
  if (verdictOptions.length === 0) return null

  return (
    <div
      ref={barRef}
      data-testid="review-bar"
      role="region"
      aria-label="Review in progress"
      tabIndex={-1}
      // The same shape as the list's bulk-action bar: a bordered card that floats just off the bottom
      // of the scrollport, rather than a full-width strip cutting across the page.
      className="sticky bottom-0 z-30 mt-6 border-t border-border bg-surface pb-safe focus:outline-none md:bottom-4 md:rounded-md md:border md:pb-0"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      {summaryOpen && (
        <div className="px-4 pt-3">
          <Textarea
            value={summary}
            onChange={(e) => {
              setSummary(e.target.value)
              if (e.target.value.trim().length > 0) setNeedsReason(false)
            }}
            placeholder={needsReason ? 'What needs to change?' : 'Add a summary (optional)'}
            aria-label="Review summary"
            aria-invalid={needsReason || undefined}
            rows={2}
            disabled={submitting}
            autoFocus
          />
          {needsReason && (
            <p className="mt-1 text-xs text-destructive" role="alert">
              Say what needs to change before sending it back.
            </p>
          )}
        </div>
      )}
      {recorded && (
        <p className="px-4 py-3 text-sm text-foreground md:hidden" role="status">
          {recorded === 'APPROVED' ? 'Approved' : recorded === 'CHANGES_REQUESTED' ? 'Changes requested' : 'Comment sent'}
        </p>
      )}
      {failedVerdict && (
        <div className="flex items-center gap-3 px-4 pt-3 text-sm text-destructive" role="alert">
          <span className="flex-1">
            {failureReason ?? "Couldn't send your review."} Your note is kept.
          </span>
          <Button size="sm" variant="outline" className="min-h-11 md:min-h-0" onClick={() => void send(failedVerdict)}>
            Retry
          </Button>
        </div>
      )}
      <div className={`flex flex-wrap items-center gap-3 px-4 py-3 ${recorded ? 'max-md:hidden' : ''}`}>
        <span className="text-sm text-foreground flex-1 min-w-0 max-md:basis-full">
          {commentable
            ? `Reviewing — ${pendingCount} pending comment${pendingCount !== 1 ? 's' : ''}`
            : 'Reviewing — approve, or request changes and say why in the summary.'}
        </span>
        {!summaryOpen && (
          <Button variant="link" size="sm" className="max-md:min-h-11" onClick={() => setSummaryOpen(true)} disabled={submitting}>
            Add summary
          </Button>
        )}
        <Button variant="ghost" size="sm" className="max-md:min-h-11" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
        {verdictOptions.map((option) => {
          const isConfirming = confirming === option.value
          return (
            <Button
              key={option.value}
              size="sm"
              variant={option.value === 'APPROVED' ? 'success' : option.value === 'CHANGES_REQUESTED' ? 'outline' : 'ghost'}
              className="max-md:min-h-11 max-md:flex-1"
              disabled={submitting}
              onClick={() => handleSubmit(option.value)}
            >
              {submitting && clickedVerdict === option.value
                ? 'Submitting…'
                : isConfirming
                  ? `Confirm: ${option.label}`
                  : option.label}
            </Button>
          )
        })}
      </div>
    </div>
  )
}
