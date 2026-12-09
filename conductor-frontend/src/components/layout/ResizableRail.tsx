'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDownIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { usePathname } from 'next/navigation'

const KEY_STEP = 16
const MAX_VIEWPORT_FRACTION = 0.35

function readStored(key: string): number | null {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return null
    const n = Number(raw)
    return Number.isNaN(n) ? null : n
  } catch {
    return null
  }
}

function writeStored(key: string, value: number) {
  try {
    localStorage.setItem(key, String(value))
  } catch {
    // storage blocked: width stays session-only
  }
}

function removeStored(key: string) {
  try {
    localStorage.removeItem(key)
  } catch {
    // storage blocked
  }
}

interface ResizableRailProps {
  storageKey: string
  defaultWidth?: number
  min?: number
  max?: number
  /** Classes for the outer, non-scrolling frame (border, background). */
  className?: string
  /** Classes for the inner content wrapper (scrolling, layout). */
  contentClassName?: string
  /** Label of the toggle that opens the rail as a top panel below md (default "Browse"). */
  mobileLabel?: string
  children: React.ReactNode
}

/**
 * Drag-resizable section rail (Docs / Knowledge / Settings). Width persists per `storageKey`.
 * The outer frame never scrolls and owns the drag handle; children live in an inner wrapper.
 */
export function ResizableRail({
  storageKey,
  defaultWidth = 224,
  min = 180,
  max = 480,
  className,
  contentClassName,
  mobileLabel = 'Browse',
  children,
}: ResizableRailProps) {
  const isDesktop = useIsDesktop()
  const pathname = usePathname()
  const [mobileOpen, setMobileOpen] = useState(false)
  useEffect(() => setMobileOpen(false), [pathname])
  const [width, setWidth] = useState(defaultWidth)
  const [viewportMax, setViewportMax] = useState(max)
  const drag = useRef<{ startX: number; startWidth: number; lastWidth: number } | null>(null)

  const effectiveMax = useCallback(
    () =>
      Math.max(
        min,
        Math.min(max, typeof window === 'undefined' ? max : Math.floor(window.innerWidth * MAX_VIEWPORT_FRACTION))
      ),
    [min, max]
  )
  const clamp = useCallback((w: number) => Math.min(effectiveMax(), Math.max(min, w)), [effectiveMax, min])

  useLayoutEffect(() => {
    setViewportMax(effectiveMax())
    const stored = readStored(storageKey)
    // Clamp only to [min, max] here: the viewport cap is display-only, so a saved 400px comes back
    // when a narrow window is widened again.
    if (stored !== null) setWidth(Math.min(max, Math.max(min, stored)))
  }, [storageKey, min, max, effectiveMax])

  useEffect(() => {
    function onResize() {
      setViewportMax(effectiveMax())
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [effectiveMax])

  useEffect(
    () => () => {
      if (drag.current) {
        drag.current = null
        document.body.classList.remove('select-none')
      }
    },
    []
  )

  // Display-only clamp; the stored/state width is untouched when the window narrows.
  const shownWidth = Math.min(viewportMax, Math.max(min, width))

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || e.isPrimary === false) return
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    drag.current = { startX: e.clientX, startWidth: shownWidth, lastWidth: shownWidth }
    document.body.classList.add('select-none')
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d) return
    d.lastWidth = clamp(d.startWidth + e.clientX - d.startX)
    setWidth(d.lastWidth)
  }

  function endDrag() {
    const d = drag.current
    if (!d) return
    drag.current = null
    document.body.classList.remove('select-none')
    writeStored(storageKey, d.lastWidth)
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const next = clamp(shownWidth + (e.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP))
    setWidth(next)
    writeStored(storageKey, next)
  }

  function reset() {
    setWidth(defaultWidth)
    removeStored(storageKey)
  }

  if (!isDesktop) {
    return (
      <div className={cn('w-full shrink-0', className)}>
        <button
          type="button"
          aria-expanded={mobileOpen}
          onClick={() => setMobileOpen((o) => !o)}
          className="flex min-h-11 w-full items-center justify-between gap-2 px-3 text-sm font-medium text-foreground"
        >
          <span className="truncate">{mobileLabel}</span>
          <ChevronDownIcon className={cn('h-4 w-4 shrink-0 transition-transform', mobileOpen && 'rotate-180')} />
        </button>
        {mobileOpen && (
          <div
            data-testid="rail-mobile-panel"
            className={cn('max-h-[60dvh] min-w-0 overflow-y-auto border-t border-border', contentClassName)}
            onClickCapture={(e) => {
              const t = e.target as HTMLElement
              const nav = t.closest('a[href], button')
              if (nav && nav.getAttribute('aria-expanded') === null) setMobileOpen(false)
            }}
          >
            {children}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className={cn('relative shrink-0 h-full', className)} style={{ width: shownWidth }}>
      <div className={cn('h-full min-w-0', contentClassName)}>{children}</div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel"
        aria-valuenow={shownWidth}
        aria-valuemin={min}
        aria-valuemax={viewportMax}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onDoubleClick={reset}
        onKeyDown={onKeyDown}
        className="absolute -right-0.5 top-0 bottom-0 w-1.5 touch-none cursor-col-resize hover:bg-primary/40 focus-visible:bg-primary/40 transition-colors z-10"
      />
    </div>
  )
}
