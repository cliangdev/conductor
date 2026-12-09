import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ResizableSplit } from './ResizableSplit'

function phone() {
  const real = window.matchMedia
  vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({
    ...real(q),
    matches: false,
  }))
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const base = { storageKey: 'k', left: <div>left pane</div>, right: <div>right pane</div> }

describe('ResizableSplit', () => {
  it('desktop: renders both panes with a drag handle', () => {
    const { container } = render(<ResizableSplit {...base} />)
    expect(screen.getByText('left pane')).toBeInTheDocument()
    expect(screen.getByText('right pane')).toBeInTheDocument()
    expect(container.querySelector('.cursor-col-resize')).not.toBeNull()
  })

  it('below md stacks panes vertically with no drag handle and no fixed widths', () => {
    phone()
    const { container } = render(<ResizableSplit {...base} />)
    expect(screen.getByText('left pane')).toBeInTheDocument()
    expect(screen.getByText('right pane')).toBeInTheDocument()
    expect(container.querySelector('.cursor-col-resize')).toBeNull()
    expect(container.firstElementChild).toHaveClass('flex-col', 'min-w-0')
    expect(container.querySelector('[style*="width"]')).toBeNull()
  })

  it('below md with rightCollapsed shows only the left pane', () => {
    phone()
    render(<ResizableSplit {...base} rightCollapsed />)
    expect(screen.queryByText('right pane')).not.toBeInTheDocument()
  })

  it('below md with mobile="tabs" shows one pane at a time and switches on tap', () => {
    phone()
    render(<ResizableSplit {...base} mobile="tabs" tabLabels={['Editor', 'Diagram']} />)
    expect(screen.getByRole('tab', { name: 'Editor' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('left pane')).toBeInTheDocument()
    expect(screen.queryByText('right pane')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Diagram' }))
    expect(screen.getByText('right pane')).toBeInTheDocument()
    expect(screen.queryByText('left pane')).not.toBeInTheDocument()
  })
})
