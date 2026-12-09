import { useSyncExternalStore } from 'react'

const DESKTOP_QUERY = '(min-width: 768px)'

function subscribe(onChange: () => void) {
  const mql = window.matchMedia(DESKTOP_QUERY)
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

const getSnapshot = () => window.matchMedia(DESKTOP_QUERY).matches
const getServerSnapshot = () => true

/** True at the Tailwind `md` breakpoint (768px) and up. Desktop during SSR and hydration. */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

export function useBreakpoint(): { isDesktop: boolean; isMobile: boolean } {
  const isDesktop = useIsDesktop()
  return { isDesktop, isMobile: !isDesktop }
}
