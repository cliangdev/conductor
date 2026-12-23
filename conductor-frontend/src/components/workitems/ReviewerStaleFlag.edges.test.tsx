import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { ReviewerStaleFlag } from './ReviewerStaleFlag'

describe('ReviewerStaleFlag added and removed documents (TP-66)', () => {
  it('names an added document as Added and a removed one as Removed, and a changed one with neither', () => {
    render(
      <ReviewerStaleFlag
        changedDocuments={[
          { documentId: 'd1', filename: 'notes.md', change: 'added', fromVersion: null, toVersion: 1 },
          { documentId: 'd2', filename: 'old.md', change: 'removed', fromVersion: 3, toVersion: null },
          { documentId: 'd3', filename: 'prd.html', change: 'changed', fromVersion: 4, toVersion: 5 },
        ]}
      />
    )
    const items = screen.getAllByRole('listitem')
    expect(items[0]).toHaveTextContent('Added: notes.md')
    expect(items[1]).toHaveTextContent('Removed: old.md')
    expect(items[2]).not.toHaveTextContent(/Added|Removed/)
    expect(within(items[2]).getByRole('link')).toHaveAttribute('href', '?doc=prd.html&compare=4..5')
  })

  it('does not link an added or removed document, since there is no version pair to compare', () => {
    render(
      <ReviewerStaleFlag
        changedDocuments={[
          { documentId: 'd2', filename: 'old.md', change: 'removed', fromVersion: 3, toVersion: null },
        ]}
      />
    )
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })
})
