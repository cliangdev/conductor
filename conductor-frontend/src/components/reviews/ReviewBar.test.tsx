import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ReviewBar, ReviewSubmitError } from './ReviewBar'

const bp = vi.hoisted(() => ({ desktop: true }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => bp.desktop }))

function renderBar(props: Partial<React.ComponentProps<typeof ReviewBar>> = {}) {
  const onSubmit = vi.fn()
  const onCancel = vi.fn()
  render(
    <ReviewBar
      pendingCount={0}
      reviewOutcomes={['approve', 'request_changes']}
      submitting={false}
      onSubmit={onSubmit}
      onCancel={onCancel}
      {...props}
    />
  )
  return { onSubmit, onCancel }
}

describe('ReviewBar', () => {
  beforeEach(() => {
    bp.desktop = true
  })

  it('offers exactly the outcomes the Workflow declares, and nothing without them', () => {
    renderBar()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Request changes' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Comment' })).not.toBeInTheDocument()
  })

  it('shows the specific reason a submit failed, keeping the note and Retry', async () => {
    renderBar({ onSubmit: vi.fn().mockRejectedValue(new ReviewSubmitError('2 of 3 comments failed to post')) })
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('2 of 3 comments failed to post')
    expect(alert).toHaveTextContent('Your note is kept')
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })

  it('approves straight away, summary or not', async () => {
    const { onSubmit } = renderBar()
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(onSubmit).toHaveBeenCalledWith('APPROVED', '')
  })

  it('holds a request for changes until the reviewer says what needs to change', async () => {
    const { onSubmit } = renderBar()
    await userEvent.click(screen.getByRole('button', { name: 'Request changes' }))

    expect(onSubmit).not.toHaveBeenCalled()
    const summary = screen.getByLabelText('Review summary')
    expect(summary).toHaveAttribute('placeholder', 'What needs to change?')
    expect(screen.getByRole('alert')).toHaveTextContent('Say what needs to change')

    await userEvent.type(summary, 'The caption still says Tiktok, not TikTok.')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Request changes' }))
    expect(onSubmit).toHaveBeenCalledWith('CHANGES_REQUESTED', 'The caption still says Tiktok, not TikTok.')
  })

  it('counts pending comments where there is a document to comment on, and says what a review is otherwise', () => {
    renderBar({ pendingCount: 2 })
    expect(screen.getByText('Reviewing — 2 pending comments')).toBeInTheDocument()
  })

  it('does not talk about comments on an item with nothing to comment on', () => {
    renderBar({ commentable: false })
    expect(screen.getByText(/approve, or request changes and say why/)).toBeInTheDocument()
    expect(screen.queryByText(/pending comment/)).not.toBeInTheDocument()
  })
})

describe('ReviewBar on phones', () => {
  it('records Approve only after a confirm tap and shows the outcome', async () => {
    const { onSubmit } = await renderMobile()
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(onSubmit).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm: Approve' }))
    expect(onSubmit).toHaveBeenCalledWith('APPROVED', '')
    expect(await screen.findByRole('status')).toHaveTextContent('Approved')
  })

  it('keeps the note and offers Retry when the send fails', async () => {
    const { onSubmit } = await renderMobile(vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined))
    await userEvent.click(screen.getByRole('button', { name: 'Request changes' }))
    await userEvent.type(screen.getByLabelText('Review summary'), 'Fix it')
    await userEvent.click(screen.getByRole('button', { name: 'Request changes' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirm: Request changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Your note is kept')
    expect(screen.getByLabelText('Review summary')).toHaveValue('Fix it')
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onSubmit).toHaveBeenCalledTimes(2)
  })

  it('publishes its height so the document never ends under the bar, and uses the safe area', async () => {
    await renderMobile()
    const bar = screen.getByTestId('review-bar')
    expect(bar.className).toContain('sticky')
    expect(bar.className).toContain('bottom-0')
    expect(bar.className).toContain('pb-safe')
    expect(document.documentElement.style.getPropertyValue('--review-bar-h')).toBe('0px')
  })

  it('publishes its height at desktop width too, for the full-view document pane', async () => {
    bp.desktop = true
    render(
      <ReviewBar pendingCount={0} reviewOutcomes={['approve']} submitting={false} onSubmit={vi.fn()} onCancel={vi.fn()} />
    )
    expect(document.documentElement.style.getPropertyValue('--review-bar-h')).toBe('0px')
  })
})

async function renderMobile(onSubmit = vi.fn()) {
  bp.desktop = false
  render(
    <ReviewBar pendingCount={0} reviewOutcomes={['approve', 'request_changes']} submitting={false} onSubmit={onSubmit} onCancel={vi.fn()} />
  )
  return { onSubmit }
}
