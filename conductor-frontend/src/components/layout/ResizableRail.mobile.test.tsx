import { useEffect } from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => false }))

import { ResizableRail } from './ResizableRail'

describe('ResizableRail below md', () => {
  it('renders a toggle instead of the drag handle and fixed width', () => {
    const { container } = render(
      <ResizableRail storageKey="k" mobileLabel="Docs">
        <a href="/x">item</a>
      </ResizableRail>
    )
    expect(screen.queryByRole('separator')).toBeNull()
    expect(screen.getByTestId('rail-mobile-panel')).not.toBeVisible()
    expect((container.firstChild as HTMLElement).style.width).toBe('')
    const toggle = screen.getByRole('button', { name: 'Docs' })
    expect(toggle.className).toContain('min-h-11')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId('rail-mobile-panel').className).toContain('overflow-y-auto')
  })

  it('closes the panel after tapping a link', () => {
    render(
      <ResizableRail storageKey="k">
        <a href="#x" onClick={(e) => e.preventDefault()}>item</a>
      </ResizableRail>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    fireEvent.click(screen.getByText('item'))
    expect(screen.getByTestId('rail-mobile-panel')).not.toBeVisible()
  })

  it('keeps the panel open when tapping an expand control', () => {
    render(
      <ResizableRail storageKey="k">
        <button aria-expanded="false">folder</button>
      </ResizableRail>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    fireEvent.click(screen.getByText('folder'))
    expect(screen.getByTestId('rail-mobile-panel')).toBeTruthy()
  })

  it('keeps the panel open when tapping a non-navigating button such as Retry', () => {
    render(
      <ResizableRail storageKey="k">
        <button>Retry</button>
      </ResizableRail>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    fireEvent.click(screen.getByText('Retry'))
    expect(screen.getByTestId('rail-mobile-panel')).toBeVisible()
  })

  it('closes the panel after tapping a data-rail-nav button', () => {
    render(
      <ResizableRail storageKey="k">
        <button data-rail-nav><span>go</span></button>
      </ResizableRail>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Browse' }))
    fireEvent.click(screen.getByText('go'))
    expect(screen.getByTestId('rail-mobile-panel')).not.toBeVisible()
  })

  it('keeps children mounted while the panel is closed', () => {
    let mounts = 0
    function Probe() {
      useEffect(() => { mounts += 1 }, [])
      return <span>probe</span>
    }
    render(
      <ResizableRail storageKey="k">
        <Probe />
      </ResizableRail>
    )
    expect(screen.getByText('probe', { selector: 'span' })).toBeInTheDocument()
    const toggle = screen.getByRole('button', { name: 'Browse' })
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(mounts).toBe(1)
  })
})
