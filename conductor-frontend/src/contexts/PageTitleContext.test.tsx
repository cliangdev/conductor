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

  it('child title wins on first mount and the parent title returns when the child unmounts', () => {
    function Parent({ showChild }: { showChild: boolean }) {
      useSetPageTitle('Layout')
      return showChild ? <Child title="Page" /> : null
    }
    const tree = (showChild: boolean) => (
      <PageTitleProvider><Parent showChild={showChild} /><Consumer /></PageTitleProvider>
    )
    const { rerender } = render(tree(true))
    expect(screen.getByTestId('t').textContent).toBe('Page')
    rerender(tree(false))
    expect(screen.getByTestId('t').textContent).toBe('Layout')
  })

  it('a later-mounted child wins after in-layout navigation and a parent title change does not override it', () => {
    function Parent({ title, page }: { title: string; page: string | null }) {
      useSetPageTitle(title)
      return page ? <Child key={page} title={page} /> : null
    }
    const tree = (title: string, page: string | null) => (
      <PageTitleProvider><Parent title={title} page={page} /><Consumer /></PageTitleProvider>
    )
    const { rerender } = render(tree('Layout', 'A'))
    rerender(tree('Layout', 'B'))
    expect(screen.getByTestId('t').textContent).toBe('B')
    rerender(tree('Layout 2', 'B'))
    expect(screen.getByTestId('t').textContent).toBe('B')
    rerender(tree('Layout 2', null))
    expect(screen.getByTestId('t').textContent).toBe('Layout 2')
  })
})
