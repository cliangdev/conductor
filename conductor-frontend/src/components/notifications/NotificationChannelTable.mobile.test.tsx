import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { NotificationChannelTable } from './NotificationChannelTable'
import type { NotificationChannelResponse } from '@/hooks/useNotifications'

vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => false }))

const channel = {
  eventType: 'WORK_ITEM_CREATED',
  provider: 'DISCORD',
  webhookUrl: 'https://discord.com/api/webhooks/123/abc',
  enabled: true,
} as NotificationChannelResponse

describe('NotificationChannelTable below md', () => {
  it('renders each channel as a card with Edit, Delete and Test always visible', () => {
    const onEdit = vi.fn()
    const onDelete = vi.fn()
    const onTest = vi.fn()
    const { container } = render(
      <NotificationChannelTable channels={[channel]} onEdit={onEdit} onDelete={onDelete} onTest={onTest} testingEventType={null} />,
    )
    expect(container.querySelector('table')).not.toBeInTheDocument()
    const card = screen.getByTestId('responsive-card')
    expect(within(card).getByText('Enabled')).toBeInTheDocument()
    expect(within(card).getByText('Webhook URL')).toBeInTheDocument()
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Test' }))
    expect(onEdit).toHaveBeenCalledWith(channel)
    expect(onDelete).toHaveBeenCalledWith('WORK_ITEM_CREATED')
    expect(onTest).toHaveBeenCalledWith('WORK_ITEM_CREATED')
  })
})
