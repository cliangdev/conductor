import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'


/** Room left between a revealed card and the edge of the list (px). */
const MARGIN = 8

/**
 * Scrolls `list` (a scroll container) just enough to show the card for thread `id`, the way
 * `scrollIntoView({ block: 'nearest' })` would, but without scrolling the page or the document beside it.
 * A card taller than the list is shown from its top. Does nothing when the card is not in the list.
 */
export function revealInList(list: HTMLElement | null, id: string): void {
  if (!list) return
  const card = Array.from(list.querySelectorAll<HTMLElement>('[data-comment-id]')).find(
    (el) => el.dataset.commentId === id
  )
  if (!card) return
  const box = list.getBoundingClientRect()
  const r = card.getBoundingClientRect()
  const above = r.top - box.top - MARGIN
  const below = r.bottom - box.bottom + MARGIN
  if (above < 0) list.scrollTop += above
  else if (below > 0) list.scrollTop += Math.min(below, above)
}

/**
 * Keeps the focused thread's card in view in the docked list. It is revealed when a thread is focused,
 * and again whenever the list changes under it (`layoutKey`: its highlight was placed after a new comment
 * was posted, a deep link switched the filter, the rail docked) — until the reader scrolls the list
 * themselves, which leaves the list where they put it.
 */
export function useRevealActive(
  listRef: RefObject<HTMLElement | null>,
  activeId: string | null,
  layoutKey: string
): void {
  const following = useRef(false)
  const lastActive = useRef<string | null>(null)

  useLayoutEffect(() => {
    if (activeId !== lastActive.current) {
      lastActive.current = activeId
      following.current = activeId !== null
    }
    if (activeId && following.current) revealInList(listRef.current, activeId)
  }, [activeId, layoutKey, listRef])

  // The list element comes and goes with the docked rail, so listen again whenever the layout changes.
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const stop = () => {
      following.current = false
    }
    el.addEventListener('wheel', stop, { passive: true })
    el.addEventListener('touchmove', stop, { passive: true })
    el.addEventListener('pointerdown', stop)
    return () => {
      el.removeEventListener('wheel', stop)
      el.removeEventListener('touchmove', stop)
      el.removeEventListener('pointerdown', stop)
    }
  }, [listRef, layoutKey])
}
