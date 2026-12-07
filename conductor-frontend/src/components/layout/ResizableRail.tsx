'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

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
  children,
}: ResizableRailProps) {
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
