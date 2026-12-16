'use client'

// COND-180: asks before unsaved editor text is dropped. `guard(proceed)` runs `proceed` at once when nothing
// is unsaved, otherwise parks it behind a prompt (the caller renders a ConfirmModal from `prompting`).
// Also covers leaving the page: `beforeunload` (close, reload, typed URL, external links) and, in the app,
// clicks on same-origin links, which Next.js handles without any event the page could cancel.
// Not covered: the browser's Back/Forward buttons inside the app (Next.js navigates on popstate before the
// page can object); `beforeunload` still asks when Back leaves the app.

import { useCallback, useEffect, useRef, useState } from 'react'

function isInAppLinkClick(e: MouseEvent): HTMLAnchorElement | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null
  const anchor = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!anchor || (anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return null
  const url = new URL(anchor.href, window.location.href)
  if (url.origin !== window.location.origin) return null
  // A link to somewhere else on this same page (a hash) leaves the editor where it is.
  if (url.pathname === window.location.pathname && url.search === window.location.search) return null
  return anchor
}

export function useUnsavedGuard(dirty: boolean) {
  const dirtyRef = useRef(dirty)
  useEffect(() => { dirtyRef.current = dirty }, [dirty])
  const [pending, setPending] = useState<(() => void) | null>(null)
  // Set while a link click the user confirmed is replayed, so the capture listener lets it through.
  const replaying = useRef(false)

  const guard = useCallback((proceed: () => void) => {
    if (dirtyRef.current) setPending(() => proceed)
    else proceed()
  }, [])

  useEffect(() => {
    if (!dirty) return
    function onBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = ''
    }
    function onClick(e: MouseEvent) {
      if (replaying.current) return
      const anchor = isInAppLinkClick(e)
      if (!anchor) return
      e.preventDefault()
      e.stopPropagation()
      setPending(() => () => {
        replaying.current = true
        try { anchor.click() } finally { replaying.current = false }
      })
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClick, true)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onClick, true)
    }
  }, [dirty])

  const stay = useCallback(() => setPending(null), [])
  const leave = useCallback(() => {
    const proceed = pending
    setPending(null)
    proceed?.()
  }, [pending])

  return { guard, prompting: pending !== null, stay, leave }
}
