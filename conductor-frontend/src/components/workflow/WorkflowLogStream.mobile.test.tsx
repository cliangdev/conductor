import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { WorkflowLogStream } from './WorkflowLogStream'

describe('WorkflowLogStream containment', () => {
  Element.prototype.scrollIntoView = () => {}

  it('scrolls inside its own bounded container and wraps long lines below md', () => {
    const { container } = render(<WorkflowLogStream runId="r1" isRunning={false} staticLog={'a'.repeat(300)} />)
    const box = container.firstElementChild as HTMLElement
    expect(box).toHaveClass('h-48', 'overflow-y-auto', 'min-w-0', 'max-w-full', 'max-md:break-all')
  })
})
