import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DocumentEmptyState } from './DocumentEmptyState'

function setup(over: Partial<React.ComponentProps<typeof DocumentEmptyState>> = {}) {
  const onNewDocument = vi.fn()
  const onUpload = vi.fn().mockResolvedValue(undefined)
  const utils = render(
    <DocumentEmptyState canEdit publishing={false} isDesktop onNewDocument={onNewDocument} onUpload={onUpload} {...over} />,
  )
  return { onNewDocument, onUpload, ...utils }
}

describe('DocumentEmptyState', () => {
  it('TP-24: an Editor sees New document and Upload, not the agents-only copy', async () => {
    const { onNewDocument } = setup()
    expect(screen.getByRole('heading', { name: 'No documents yet' })).toBeInTheDocument()
    expect(screen.queryByText(/will show up here once created/)).not.toBeInTheDocument()
    expect(screen.queryByText(/authored by agents/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload document' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'New document' }))
    expect(onNewDocument).toHaveBeenCalledTimes(1)
  })

  it('TP-24: a non-Editor sees the read-only empty state with no actions', () => {
    setup({ canEdit: false })
    expect(screen.getByRole('heading', { name: 'No documents yet' })).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('below 768px an Editor keeps Upload but gets no New document control', () => {
    setup({ isDesktop: false })
    expect(screen.getByRole('button', { name: 'Upload document' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New document' })).not.toBeInTheDocument()
  })

  it('TP-25: a Publishing Workflow item shows no New document control and no placeholder', () => {
    const { container } = setup({ publishing: true })
    expect(screen.queryByRole('button', { name: 'New document' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Upload document' })).not.toBeInTheDocument()
    expect(container).toBeEmptyDOMElement()
  })

  it('TP-180: the Upload button always shows its label and is at least 44px high below md', () => {
    setup({ isDesktop: false })
    const button = screen.getByRole('button', { name: 'Upload document' })
    const label = within(button).getByText('Upload document')
    expect(label.className).not.toMatch(/\bhidden\b/)
    expect(button.className).toContain('max-md:min-h-11')
  })
})
