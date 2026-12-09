import { useCallback, useEffect, useState, type RefObject } from 'react'

/**
 * Whether a horizontal scroller has more content to its right, for a right-edge fade that tells a phone
 * user a tab strip scrolls. Re-checks on scroll (pass the returned `onScroll`), on resize, and when
 * `deps` change.
 */
export function useScrollFade(ref: RefObject<HTMLElement | null>, deps: unknown[] = []) {
  const [moreRight, setMoreRight] = useState(false)
  const update = useCallback(() => {
    const el = ref.current
    if (!el) return
    setMoreRight(el.scrollWidth - el.scrollLeft - el.clientWidth > 1)
  }, [ref])
  useEffect(() => {
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [update, ...deps])
  return { moreRight, onScroll: update }
}

/** The fade itself, applied only below md. */
export const SCROLL_FADE_CLASS = 'max-md:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)]'
