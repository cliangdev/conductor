import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'

const apiPost = vi.fn()
vi.mock('@/lib/api', () => ({
  apiPost: (...a: unknown[]) => apiPost(...a),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))

import { TikTokConnectChoice } from './TikTokConnectChoice'

const URL = '/api/v1/projects/proj-1/integrations/tiktok/oauth/authorize'

function renderChoice(props: { sandboxAvailable?: boolean; isAdmin: boolean; disabled?: boolean }) {
  return render(
    <TikTokConnectChoice projectId="proj-1" accessToken="tok" onError={vi.fn()} {...props} />
  )
}

describe('TikTokConnectChoice', () => {
  beforeEach(() => {
    cleanup()
    apiPost.mockReset()
    apiPost.mockResolvedValue({ authorizationUrl: '#' })
  })

  it('TP-8 admin with sandbox available sees Production preselected and Sandbox sends environment=sandbox', async () => {
    renderChoice({ sandboxAvailable: true, isAdmin: true })
    expect((screen.getByLabelText('Production') as HTMLInputElement).checked).toBe(true)
    expect(screen.getByText(/TikTok app review, with sandbox target users/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Sandbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Authorize' }))
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith(URL, { environment: 'sandbox' }, 'tok'))
  })

  it('TP-8 admin leaving Production selected sends the same body as today', async () => {
    renderChoice({ sandboxAvailable: true, isAdmin: true })
    fireEvent.click(screen.getByRole('button', { name: 'Authorize' }))
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith(URL, {}, 'tok'))
  })

  it('with no Production platform app, Authorize is off for Production but on once Sandbox is chosen', async () => {
    renderChoice({ sandboxAvailable: true, isAdmin: true, disabled: true })
    expect((screen.getByRole('button', { name: 'Authorize' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Sandbox'))
    const button = screen.getByRole('button', { name: 'Authorize' }) as HTMLButtonElement
    expect(button.disabled).toBe(false)
    fireEvent.click(button)
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith(URL, { environment: 'sandbox' }, 'tok'))
  })

  it('with no Production platform app and no choice offered, Authorize stays off', () => {
    renderChoice({ sandboxAvailable: false, isAdmin: true, disabled: true })
    expect((screen.getByRole('button', { name: 'Authorize' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('TP-9 sandboxAvailable=false shows no choice and sends the unchanged request', async () => {
    renderChoice({ sandboxAvailable: false, isAdmin: true })
    expect(screen.queryByLabelText('Sandbox')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Authorize' }))
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith(URL, {}, 'tok'))
  })

  it('TP-9 sandboxAvailable absent shows no choice', () => {
    renderChoice({ isAdmin: true })
    expect(screen.queryByLabelText('Sandbox')).toBeNull()
  })

  it('TP-10 non-admin sees only Production even when sandbox is available', async () => {
    renderChoice({ sandboxAvailable: true, isAdmin: false })
    expect(screen.queryByLabelText('Sandbox')).toBeNull()
    expect(screen.queryByLabelText('Production')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Authorize' }))
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith(URL, {}, 'tok'))
  })
})
