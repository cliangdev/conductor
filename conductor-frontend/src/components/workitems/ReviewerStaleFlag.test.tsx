import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ReviewerStaleFlag } from './ReviewerStaleFlag'

describe('ReviewerStaleFlag', () => {
  it('shows "Changed since you reviewed" with a compare link per changed document', () => {
    render(
      <ReviewerStaleFlag
        changedDocuments={[
          { documentId: 'd1', filename: 'prd.html', change: 'changed', fromVersion: 4, toVersion: 5 },
          { documentId: 'd2', filename: 'my notes.md', change: 'changed', fromVersion: 1, toVersion: 3 },
        ]}
      />
    )
    expect(screen.getByText('Changed since you reviewed')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Compare prd\.html, version 4 with version 5/ })).toHaveAttribute(
      'href',
      '?doc=prd.html&compare=4..5'
    )
    expect(screen.getByRole('link', { name: /my notes\.md/ })).toHaveAttribute(
      'href',
      '?doc=my%20notes.md&compare=1..3'
    )
  })

  it('names a document without a version pair but does not link it', () => {
    render(
      <ReviewerStaleFlag
        changedDocuments={[{ documentId: 'd1', filename: 'new.md', change: 'added', fromVersion: null, toVersion: 1 }]}
      />
    )
    expect(screen.getByText('new.md')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
  })

  it('renders nothing for a verdict that is not stale', () => {
    const { container } = render(<ReviewerStaleFlag changedDocuments={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})
