'use client'

import { useState } from 'react'
import { XIcon } from 'lucide-react'
import { Alert } from '@/components/ui/alert'

const STORAGE_KEY = 'desktop_only_notice_dismissed'

function readDismissed(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/** Info banner shown by editors below `md`: they render read-only there. Dismissible for the
 *  session; never blocks the content under it. */
export function DesktopOnlyNotice({ className }: { className?: string }) {
  const [dismissed, setDismissed] = useState(readDismissed)
  if (dismissed) return null

  function dismiss() {
    try {
      sessionStorage.setItem(STORAGE_KEY, '1')
    } catch {
      // storage unavailable: dismiss for this mount only
    }
    setDismissed(true)
  }

  return (
    <Alert variant="info" className={className}>
      <div className="flex items-start justify-between gap-2">
        <p>Best edited on desktop. You can read it here.</p>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss notice"
          className="-m-1 flex h-8 w-8 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
        >
          <XIcon className="h-4 w-4" />
        </button>
      </div>
    </Alert>
  )
}
