'use client'

import { useCallback, useEffect, useState } from 'react'
import { cn } from '@/lib/utils'

const KEY_STEP = 16

interface ResizableRailProps {
  storageKey: string
  defaultWidth?: number
  min?: number
  max?: number
  className?: string
  children: React.ReactNode
}

/**
 * Drag-resizable section rail (Docs / Knowledge / Settings). Width persists per `storageKey`.
 * Initial render uses `defaultWidth` and the stored value is applied in an effect, so server and
 * client markup match.
 */
export function ResizableRail({
  storageKey,
  defaultWidth = 224,
  min = 180,
  max = 480,
  className,
  children,
}: ResizableRailProps) {
  const [width, setWidth] = useState(defaultWidth)
  const clamp = useCallback((w: number) => Math.min(max, Math.max(min, w)), [min, max])

  useEffect(() => {
    const raw = localStorage.getItem(storageKey)
    if (raw === null) return
    const stored = Number(raw)
    if (!Number.isNaN(stored)) setWidth(clamp(stored))
  }, [storageKey, clamp])

  function startResize(e: React.MouseEvent) {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = width
    let lastWidth = startWidth

    document.body.classList.add('select-none')

    function onMouseMove(ev: MouseEvent) {
      lastWidth = clamp(startWidth + ev.clientX - startX)
      setWidth(lastWidth)
    }

    function onMouseUp() {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      document.body.classList.remove('select-none')
      localStorage.setItem(storageKey, String(lastWidth))
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const next = clamp(width + (e.key === 'ArrowRight' ? KEY_STEP : -KEY_STEP))
    setWidth(next)
    localStorage.setItem(storageKey, String(next))
  }

  function reset() {
    setWidth(defaultWidth)
    localStorage.removeItem(storageKey)
  }

  return (
    <div className={cn('relative shrink-0', className)} style={{ width }}>
      {children}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize panel"
        aria-valuenow={width}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        onMouseDown={startResize}
        onDoubleClick={reset}
        onKeyDown={onKeyDown}
        className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-primary/40 focus-visible:bg-primary/40 transition-colors z-10"
      />
    </div>
  )
}
