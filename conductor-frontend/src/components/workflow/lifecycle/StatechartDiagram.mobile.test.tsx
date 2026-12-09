import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('@/components/workflow/FlowCanvas', () => ({ FlowCanvas: () => <div data-testid="canvas" /> }))

import { StatechartDiagram } from './StatechartDiagram'

describe('StatechartDiagram containment', () => {
  it('wraps the canvas in an overflow-hidden, width-bounded container', () => {
    render(
      <StatechartDiagram
        statuses={[{ id: 'A', label: 'A', category: 'todo', initial: true } as never]}
        transitions={[]}
      />,
    )
    const box = screen.getByTestId('statechart-diagram-container')
    expect(box).toHaveClass('overflow-hidden', 'w-full', 'max-w-full', 'min-w-0', 'md:contents')
    expect(box).toContainElement(screen.getByTestId('canvas'))
  })
})
