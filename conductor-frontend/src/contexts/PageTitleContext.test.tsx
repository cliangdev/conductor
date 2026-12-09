import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PageTitleProvider, usePageTitle, useSetPageTitle } from './PageTitleContext'

function Child({ title }: { title: string }) {
  useSetPageTitle(title)
  return null
}
function Consumer() {
  return <div data-testid="t">{usePageTitle() ?? 'none'}</div>
}

describe('usePageTitle', () => {
  it('propagates a title from a child to a consumer and clears on unmount', () => {
    const tree = (show: boolean, title = 'Issues') => (
      <PageTitleProvider>{show && <Child title={title} />}<Consumer /></PageTitleProvider>
    )
    const { rerender } = render(tree(true))
    expect(screen.getByTestId('t').textContent).toBe('Issues')
    rerender(tree(true, 'Docs'))
    expect(screen.getByTestId('t').textContent).toBe('Docs')
    rerender(tree(false))
    expect(screen.getByTestId('t').textContent).toBe('none')
  })
})
