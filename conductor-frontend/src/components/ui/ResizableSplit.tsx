'use client'

import { useEffect, useRef, useState, ReactNode } from 'react'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { readPersistedString, writePersisted } from '@/lib/persisted'
import { cn } from '@/lib/utils'

interface ResizableSplitProps {
  storageKey: string
  defaultFraction?: number
  min?: number
  left: ReactNode
  right: ReactNode
  rightCollapsed?: boolean
  /** Below md there is no drag handle: `stack` (default) puts the panes one above the other,
   *  `tabs` shows one pane at a time behind a tab bar. */
  mobile?: 'stack' | 'tabs'
  /** Tab labels for `mobile="tabs"`: [left, right]. */
  tabLabels?: [string, string]
}

function MobileSplit({
  left,
  right,
  rightCollapsed,
  mobile,
  tabLabels,
}: Pick<ResizableSplitProps, 'left' | 'right' | 'rightCollapsed' | 'mobile' | 'tabLabels'>) {
  const [active, setActive] = useState<0 | 1>(0)

  if (rightCollapsed) {
    return <div className="flex min-w-0 flex-1 flex-col overflow-hidden">{left}</div>
  }

  if (mobile === 'tabs') {
    const labels = tabLabels ?? ['Left', 'Right']
    return (
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div role="tablist" className="flex shrink-0 border-b border-border">
          {labels.map((label, i) => (
            <button
              key={label}
              type="button"
              role="tab"
              aria-selected={active === i}
              onClick={() => setActive(i as 0 | 1)}
              className={cn(
                'min-h-11 flex-1 border-b-2 px-3 text-sm font-medium',
                active === i
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground'
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div role="tabpanel" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {active === 0 ? left : right}
        </div>
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{left}</div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-t border-border">
        {right}
      </div>
    </div>
  )
}

export function ResizableSplit({
  storageKey,
  defaultFraction = 0.5,
  min = 240,
  left,
  right,
  rightCollapsed = false,
  mobile = 'stack',
  tabLabels,
}: ResizableSplitProps) {
  const isDesktop = useIsDesktop()
  const containerRef = useRef<HTMLDivElement>(null)

  const [leftPx, setLeftPx] = useState<number | null>(null)

  // Resolve initial width from localStorage fraction or default
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const stored = readPersistedString(storageKey, '')
    const fraction = stored ? parseFloat(stored) : defaultFraction
    const width = Math.max(min, Math.min(container.clientWidth - min, container.clientWidth * fraction))
    setLeftPx(width)

    // Keep ratio on container resize
    const observer = new ResizeObserver((entries) => {
      const w = entries[0].contentRect.width
      setLeftPx((prev) => {
        if (prev === null) return Math.max(min, Math.min(w - min, w * fraction))
        const f = parseFloat(readPersistedString(storageKey, String(defaultFraction)))
        return Math.max(min, Math.min(w - min, w * f))
      })
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [storageKey, defaultFraction, min])

  function startResize(e: React.MouseEvent) {
    e.preventDefault()
    const container = containerRef.current
    if (!container) return

    const startX = e.clientX
    const startWidth = leftPx ?? container.clientWidth * defaultFraction

    document.body.classList.add('select-none')

    function onMouseMove(ev: MouseEvent) {
      const containerWidth = container!.clientWidth
      const next = Math.max(min, Math.min(containerWidth - min, startWidth + ev.clientX - startX))
      setLeftPx(next)
    }

    function onMouseUp(ev: MouseEvent) {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      document.body.classList.remove('select-none')
      const containerWidth = container!.clientWidth
      const next = Math.max(min, Math.min(containerWidth - min, startWidth + ev.clientX - startX))
      const fraction = next / containerWidth
      writePersisted(storageKey, String(fraction))
    }

    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
  }

  if (!isDesktop) {
    return (
      <MobileSplit left={left} right={right} rightCollapsed={rightCollapsed} mobile={mobile} tabLabels={tabLabels} />
    )
  }

  if (rightCollapsed) {
    return (
      <div ref={containerRef} className="flex flex-1 overflow-hidden">
        <div className="flex flex-col flex-1 overflow-hidden">{left}</div>
      </div>
    )
  }

  return (
    <div ref={containerRef} className="flex flex-1 overflow-hidden">
      {/* Left pane */}
      <div
        className="flex flex-col overflow-hidden shrink-0"
        style={{ width: leftPx ?? '50%' }}
      >
        {left}
      </div>

      {/* Drag handle */}
      <div
        className="w-1 shrink-0 cursor-col-resize bg-border hover:bg-primary/40 transition-colors"
        onMouseDown={startResize}
      />

      {/* Right pane */}
      <div className="flex flex-col flex-1 overflow-hidden">{right}</div>
    </div>
  )
}
