'use client'

// The Post page's header actions: the readiness sentence and the one primary move (the author's), or
// the assigned reviewer's verdict pair — and beside either, the More menu with every other move. One
// primary action per screen; the rest one click away.

import { useEffect, useRef } from 'react'
import { registerPinnedBar } from '@/lib/pinnedBars'
import { Button } from '@/components/ui/button'
import { PublishReadinessAction, SANDBOX_NOTICE, type PublishReadinessState } from '@/components/marketing/publishReadiness'

export interface PostHeaderActionsProps {
  readiness: PublishReadinessState
  /** The viewer is the assigned reviewer of this Post: Approve / Request changes are theirs. */
  reviewerActs: boolean
  reviewSubmitting: boolean
  /** Approving behind an unmet gate records a verdict the Workflow cannot act on, so it waits. */
  gateReady: boolean
  onApprove: () => void
  onRequestChanges: () => void
  menu: React.ReactNode
  /** A selected destination is a Sandbox TikTok account. */
  sandboxTikTok?: boolean
}

export function PostHeaderActions({
  readiness,
  reviewerActs,
  reviewSubmitting,
  gateReady,
  onApprove,
  onRequestChanges,
  menu,
  sandboxTikTok = false,
}: PostHeaderActionsProps) {
  const pinnedRef = useRef<HTMLDivElement>(null)

  // Below md the verdict pair is pinned to the bottom; publish its height so the Post body can pad for it.
  useEffect(() => {
    const el = pinnedRef.current
    if (!reviewerActs || !el) return
    const bar = registerPinnedBar({ fixed: true })
    const publish = () => bar.update(getComputedStyle(el).position === 'fixed' ? el.offsetHeight : 0)
    publish()
    window.addEventListener('resize', publish)
    return () => {
      window.removeEventListener('resize', publish)
      bar.release()
    }
  }, [reviewerActs])

  return (
    <div className="flex max-w-full flex-wrap items-center justify-end gap-2" data-testid="post-header-actions">
      <PublishReadinessAction state={readiness} forReviewer={reviewerActs} />
      {sandboxTikTok && (
        <p className="min-w-0 text-sm text-muted-foreground max-sm:basis-full max-sm:text-right" data-testid="sandbox-notice">
          {SANDBOX_NOTICE}
        </p>
      )}
      {reviewerActs && (
        <div
          ref={pinnedRef}
          data-testid="post-review-actions"
          className="flex items-center gap-2 max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:z-30 max-md:border-t max-md:border-border max-md:bg-background max-md:p-3 max-md:pb-safe max-md:[&>button]:min-h-11 max-md:[&>button]:flex-1"
        >
          <Button variant="outline" size="sm" onClick={onRequestChanges} disabled={reviewSubmitting}>
            Request changes
          </Button>
          <Button size="sm" onClick={onApprove} disabled={reviewSubmitting || !gateReady}>
            Approve
          </Button>
        </div>
      )}
      {menu}
    </div>
  )
}
