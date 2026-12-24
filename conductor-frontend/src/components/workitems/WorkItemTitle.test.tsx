import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PageTitleProvider, usePageTitle } from '@/contexts/PageTitleContext'
import { can } from '@/lib/permissions'
import { WorkItemTitle } from './WorkItemTitle'

const { toastErrorSpy } = vi.hoisted(() => ({ toastErrorSpy: vi.fn() }))
vi.mock('@/components/ui/toast', async () => {
  const actual = await vi.importActual<typeof import('@/components/ui/toast')>('@/components/ui/toast')
  return { ...actual, toastError: toastErrorSpy }
})

let calls: { url: string; method?: string; body: unknown }[] = []
let rejection: { status: number; detail: string } | null = null

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  calls.push({ url, method: init?.method, body: JSON.parse(String(init?.body ?? '{}')) })
  if (rejection)
    return {
      ok: false, status: rejection.status,
      headers: { get: () => 'application/json' },
      json: async () => ({ detail: rejection!.detail }),
    }
  return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({}) }
})

beforeEach(() => {
  calls = []
  rejection = null
  toastErrorSpy.mockClear()
  fetchMock.mockClear()
  vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.test')
  vi.stubGlobal('fetch', fetchMock)
})

function TabTitle() {
  return <span data-testid="tab">{usePageTitle()}</span>
}

function setup(canEdit = true) {
  const onSaved = vi.fn()
  render(
    <PageTitleProvider>
      <h1>
        <WorkItemTitle projectId="p1" workItemId="wi-1" token="tok" title="Old title" canEdit={canEdit} onSaved={onSaved} />
      </h1>
      <TabTitle />
    </PageTitleProvider>,
  )
  return { onSaved, user: userEvent.setup() }
}

describe('WorkItemTitle', () => {
  it('TP-51: Enter saves the new title by PATCH, shows it and updates the tab title', async () => {
    const { user, onSaved } = setup()
    expect(screen.getByTestId('tab')).toHaveTextContent('Old title')
    await user.click(screen.getByRole('button', { name: 'Old title' }))
    const input = screen.getByRole('textbox', { name: 'Title' })
    await user.clear(input)
    await user.type(input, '  Brand new title  {Enter}')
    await waitFor(() => expect(calls).toHaveLength(1))
    expect(calls[0].method).toBe('PATCH')
    expect(calls[0].url).toContain('/api/v2/projects/p1/work-items/wi-1')
    expect(calls[0].body).toEqual({ title: 'Brand new title' })
    expect(await screen.findByRole('button', { name: 'Brand new title' })).toBeInTheDocument()
    expect(screen.getByTestId('tab')).toHaveTextContent('Brand new title')
    expect(onSaved).toHaveBeenCalledWith('Brand new title')
  })

  it('TP-51: blur saves too', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Old title' }))
    await user.type(screen.getByRole('textbox', { name: 'Title' }), ' v2')
    await user.tab()
    await waitFor(() => expect(calls[0]?.body).toEqual({ title: 'Old title v2' }))
  })

  it('TP-51: Escape cancels without sending and returns focus to the title', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Old title' }))
    await user.type(screen.getByRole('textbox', { name: 'Title' }), ' changed{Escape}')
    expect(calls).toHaveLength(0)
    const button = screen.getByRole('button', { name: 'Old title' })
    expect(button).toHaveFocus()
  })

  it('TP-51: a failed save reverts and shows an error toast', async () => {
    rejection = { status: 500, detail: 'Boom' }
    const { user, onSaved } = setup()
    await user.click(screen.getByRole('button', { name: 'Old title' }))
    const input = screen.getByRole('textbox', { name: 'Title' })
    await user.clear(input)
    await user.type(input, 'Doomed{Enter}')
    await waitFor(() => expect(toastErrorSpy).toHaveBeenCalledWith('Boom'))
    expect(screen.getByRole('button', { name: 'Old title' })).toBeInTheDocument()
    expect(screen.getByTestId('tab')).toHaveTextContent('Old title')
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('TP-52: a blank title shows "A title is required" and sends nothing', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Old title' }))
    const input = screen.getByRole('textbox', { name: 'Title' })
    await user.clear(input)
    await user.type(input, '   {Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('A title is required')
    expect(calls).toHaveLength(0)
    await user.tab()
    expect(calls).toHaveLength(0)
  })

  it('TP-54: a Reviewer-only member sees plain text', () => {
    setup(can(['REVIEWER'], 'issue.edit'))
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Old title')
  })

  it('clicking another field saves the title and leaves focus on that field', async () => {
    const { user, onSaved } = setup()
    render(<input aria-label="Other field" />)
    await user.click(screen.getByRole('button', { name: 'Old title' }))
    await user.type(screen.getByRole('textbox', { name: 'Title' }), ' more')
    // Focus moves the way a click moves it: the blur saves, then nothing may take focus back.
    screen.getByRole('textbox', { name: 'Other field' }).focus()
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(screen.getByRole('textbox', { name: 'Other field' })).toHaveFocus()
  })

  it('Enter puts focus back on the title', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('button', { name: 'Old title' }))
    await user.type(screen.getByRole('textbox', { name: 'Title' }), ' x{Enter}')
    await waitFor(() => expect(screen.getByRole('button', { name: /x$/ })).toHaveFocus())
  })
})
