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
