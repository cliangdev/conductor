import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemberRow } from './MemberRow'

const member = {
  userId: 'u2', name: 'Creator User', email: 'a-very-long-email-address@example-company.com',
  avatarUrl: null, role: 'CREATOR', roles: ['CREATOR'], joinedAt: '2024-01-15T00:00:00Z',
} as never

describe('MemberRow on phones', () => {
  it('stacks identity above controls below md and lets the text shrink', () => {
    const { container } = render(
      <MemberRow member={member} isAdmin currentUserId="u1" onRoleChange={vi.fn()} onRemove={vi.fn()} />,
    )
    const row = container.firstElementChild as HTMLElement
    expect(row).toHaveClass('flex-col', 'md:flex-row', 'md:items-center', 'md:justify-between')
    expect(screen.getByText('Creator User').parentElement).toHaveClass('min-w-0')
    expect(screen.getByText(/a-very-long/)).toHaveClass('break-all')
  })

  it('gives Remove a 44px touch target below md', () => {
    render(<MemberRow member={member} isAdmin currentUserId="u1" onRoleChange={vi.fn()} onRemove={vi.fn()} />)
    expect(screen.getByRole('button', { name: /remove creator user/i })).toHaveClass('max-md:min-h-11')
  })
})
