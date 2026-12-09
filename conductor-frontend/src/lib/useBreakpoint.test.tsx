import { describe, it, expect, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { useBreakpoint } from './useBreakpoint'

type Listener = () => void
function mockMatchMedia(initial: boolean) {
  let matches = initial
  const listeners = new Set<Listener>()
  window.matchMedia = ((query: string) => ({
    get matches() { return matches },
    media: query,
    addEventListener: (_: string, l: Listener) => listeners.add(l),
    removeEventListener: (_: string, l: Listener) => listeners.delete(l),
  })) as unknown as typeof window.matchMedia
  return (next: boolean) => { matches = next; listeners.forEach((l) => l()) }
}

function Probe() {
  const { isDesktop, isMobile } = useBreakpoint()
  return <div data-testid="p">{`${isDesktop ? 'desktop' : 'mobile'}-${String(isMobile)}`}</div>
}

describe('useBreakpoint', () => {
  afterEach(() => { delete (window as { matchMedia?: unknown }).matchMedia })

  it('returns the desktop value during SSR', () => {
    expect(renderToString(<Probe />)).toContain('desktop-false')
  })

  it('updates on the client and when crossing 768px', () => {
    const set = mockMatchMedia(false)
    render(<Probe />)
    expect(screen.getByTestId('p').textContent).toBe('mobile-true')
    act(() => set(true))
    expect(screen.getByTestId('p').textContent).toBe('desktop-false')
    act(() => set(false))
    expect(screen.getByTestId('p').textContent).toBe('mobile-true')
  })
})
