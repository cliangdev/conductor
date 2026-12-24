'use client'

// COND-180: asks before unsaved editor text is dropped. `guard(proceed)` runs `proceed` at once when nothing
// is unsaved, otherwise parks it behind a prompt (the caller renders a ConfirmModal from `prompting`).
// Also covers leaving the page: `beforeunload` (close, reload, typed URL, external links) and, in the app,
// clicks on same-origin links, which Next.js handles without any event the page could cancel.
// Back and Forward: while dirty, one sentinel history entry (same URL, marked in history.state) is pushed. Back
// then pops onto the original entry; a capture-phase popstate listener stops Next's own listener from
// navigating, pushes the sentinel again and opens the prompt. Discard takes the sentinel off, closes the editor
// (`closeEditor`) and then goes back once more: to where Back would have gone, or nowhere when the Work Item is
// the first entry, in which case the editor has still closed in place. The sentinel is taken off again when the
// text is saved or cancelled. A confirmed in-app link click, and a confirmed `guard()` action such as a tab
// switch, take the sentinel off first and only then run: whatever they write to the address bar lands on the
// original entry, which is the one that stays.
// Not covered: navigation started by code (router.push from the command palette or a shortcut).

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

const MARK = '__conductorUnsavedGuard'

export function useUnsavedGuard(dirty: boolean, closeEditor?: () => void, onDiscard?: () => void) {
  const onDiscardRef = useRef(onDiscard)
  useEffect(() => { onDiscardRef.current = onDiscard })
  const closeEditorRef = useRef(closeEditor)
  useEffect(() => { closeEditorRef.current = closeEditor })
  // True from the moment the guard takes its own entry off until the pop is delivered: the guard's popstate
  // listener must let that one through. Reset when the guard is armed again.
  const leavingRef = useRef(false)
  const dirtyRef = useRef(dirty)
  useEffect(() => { dirtyRef.current = dirty }, [dirty])
  const [pending, setPending] = useState<(() => void) | null>(null)
  // Set while a link click the user confirmed is replayed, so the capture listener lets it through.
  const replaying = useRef(false)

  const guard = useCallback((proceed: () => void) => {
    if (!dirtyRef.current) return proceed()
    setPending(() => () => {
      if (!window.history.state?.[MARK]) return proceed()
      leavingRef.current = true
      window.addEventListener('popstate', () => {
          leavingRef.current = false
        proceed()
      }, { once: true })
      window.history.back()
    })
  }, [])

  useEffect(() => {
    if (!dirty) return
    leavingRef.current = false
    let samePageNav = false
    function onBeforeUnload(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = ''
    }
    function onClick(e: MouseEvent) {
      if (replaying.current) return
      const anchor = isInAppLinkClick(e)
      if (!anchor) {
        // A link to a hash on this page: some browsers report that as a popstate too, which is not Back.
        if ((e.target as Element | null)?.closest?.('a[href]')) {
          samePageNav = true
          setTimeout(() => { samePageNav = false }, 50)
        }
        return
      }
      e.preventDefault()
      e.stopPropagation()
      setPending(() => () => {
        // Take the sentinel off first, and follow the link once that Back has settled, so the link's page
        // does not leave the sentinel behind it.
        leavingRef.current = true
        window.addEventListener('popstate', () => {
          replaying.current = true
          try { anchor.click() } finally { replaying.current = false }
        }, { once: true })
        window.history.back()
      })
    }
    window.history.pushState({ ...(window.history.state ?? {}), [MARK]: true }, '', window.location.href)
    function onPopState(e: PopStateEvent) {
      if (leavingRef.current || samePageNav || e.state?.[MARK]) return
      e.stopImmediatePropagation()
      window.history.pushState({ ...(e.state ?? {}), [MARK]: true }, '', window.location.href)
      setPending(() => () => {
        leavingRef.current = true
        window.addEventListener('popstate', () => {
        closeEditorRef.current?.()
          // One more step to where Back was heading; with nothing before this entry it does nothing and the
          // editor has closed in place. leavingRef stays set until the guard is armed again.
          window.history.back()
        }, { once: true })
        window.history.back()
      })
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    document.addEventListener('click', onClick, true)
    window.addEventListener('popstate', onPopState, true)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      document.removeEventListener('click', onClick, true)
      window.removeEventListener('popstate', onPopState, true)
      // Only while the sentinel is still the current entry: otherwise a navigation has already moved on.
      if (!leavingRef.current && window.history.state?.[MARK]) window.history.back()
    }
  }, [dirty])

  const stay = useCallback(() => setPending(null), [])
  const leave = useCallback(() => {
    const proceed = pending
    setPending(null)
    // Whatever the prompt guarded, a confirmed Discard drops the unsaved text, so its stored draft goes too.
    onDiscardRef.current?.()
    proceed?.()
  }, [pending])

  return { guard, prompting: pending !== null, stay, leave }
}
