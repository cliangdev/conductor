import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ListToolbar } from './ListToolbar'

describe('ListToolbar phone layout', () => {
  it('flattens the filter group so Filter and Sort share one row under the search box', () => {
    render(
      <ListToolbar
        typeOptions={[]}
        statusOptions={[]}
        activeFilters={[]}
        onAddFilter={() => {}}
        onRemoveFilter={() => {}}
        sortKey="updated"
        onSortChange={() => {}}
        query=""
        onQueryChange={() => {}}
      />,
    )
    const group = screen.getByRole('searchbox', { name: 'Search' }).parentElement!.parentElement!
    expect(group.className).toContain('max-md:contents')
    expect(document.querySelector('label[for="wi-sort"]')!.parentElement!.className).toContain('max-md:ml-auto')
  })
})
