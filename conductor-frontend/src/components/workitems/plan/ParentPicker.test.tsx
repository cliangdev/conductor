import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { patchDelivery, apiGet } = vi.hoisted(() => ({ patchDelivery: vi.fn(), apiGet: vi.fn() }))

vi.mock('@/lib/delivery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/delivery')>()
  return { ...actual, patchDelivery }
})
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return { ...actual, apiGet }
})

import { ParentPicker } from './ParentPicker'

const PRD = { id: 'prd-y', displayId: 'COND-120', title: 'Checkout PRD' }
const OTHER = { id: 'wi-9', displayId: 'COND-9', title: 'Something else' }

function setup(parentWorkItemId: string | null = null) {
  const onChanged = vi.fn()
  render(<ParentPicker projectId="p1" issueId="wi-1" token="tok" parentWorkItemId={parentWorkItemId} onChanged={onChanged} />)
  return { onChanged, user: userEvent.setup() }
}

function lastSearch(): URLSearchParams {
  const url = String(apiGet.mock.calls.at(-1)![0])
  return new URL(url, 'http://x').searchParams
}

beforeEach(() => {
  vi.clearAllMocks()
  apiGet.mockResolvedValue([PRD, OTHER])
  patchDelivery.mockResolvedValue({})
})

describe('ParentPicker', () => {
  it('searches the server by what is typed, picks a result and saves parentWorkItemId', async () => {
    const { user, onChanged } = setup()
    await user.type(screen.getByRole('combobox', { name: 'Set parent' }), 'checkout')

    await waitFor(() => expect(lastSearch().get('q')).toBe('checkout'))
    expect(lastSearch().get('parentId')).toBe('any')
    await user.click(await screen.findByRole('option', { name: /COND-120/ }))

    expect(patchDelivery).toHaveBeenCalledWith('p1', 'wi-1', { parentWorkItemId: 'prd-y' }, 'tok')
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ parentWorkItemId: 'prd-y' }))
  })

  it('picks with the keyboard: arrows move, Enter saves, Escape closes', async () => {
    const { user, onChanged } = setup()
    const box = screen.getByRole('combobox', { name: 'Set parent' })
    await user.click(box)
    await screen.findAllByRole('option')
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(patchDelivery).toHaveBeenCalledWith('p1', 'wi-1', { parentWorkItemId: 'wi-9' }, 'tok'))
    await waitFor(() => expect(onChanged).toHaveBeenCalled())
  })

  it('Enter right after typing never saves a row of the older search', async () => {
    const { user } = setup()
    const box = screen.getByRole('combobox', { name: 'Set parent' })
    await user.click(box)
    await screen.findAllByRole('option')
    let answer!: (rows: unknown[]) => void
    apiGet.mockImplementation(() => new Promise((resolve) => { answer = resolve }))

    await user.type(box, 'COND-9{Enter}')
    await waitFor(() => expect(lastSearch().get('q')).toBe('COND-9'))
    await user.keyboard('{Enter}')
    expect(patchDelivery).not.toHaveBeenCalled()

    answer([OTHER])
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(patchDelivery).toHaveBeenCalledWith('p1', 'wi-1', { parentWorkItemId: 'wi-9' }, 'tok'))
  })

  it('Escape closes the list', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('combobox', { name: 'Set parent' }))
    await screen.findAllByRole('option')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('announces how many results match', async () => {
    const { user } = setup()
    await user.click(screen.getByRole('combobox', { name: 'Set parent' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('2 matching Work Items'))
  })

  it('never offers the item itself or its current parent', async () => {
    apiGet.mockResolvedValue([{ id: 'wi-1', displayId: 'COND-1', title: 'Me' }, PRD, OTHER])
    const { user } = setup('prd-y')
    await user.click(screen.getByRole('combobox', { name: 'Set parent' }))
    const options = await screen.findAllByRole('option')
    expect(options).toHaveLength(1)
    expect(options[0]).toHaveTextContent('COND-9')
  })

  it('Clear sends the clear value', async () => {
    const { user, onChanged } = setup('prd-y')
    await user.click(screen.getByRole('button', { name: 'Clear parent' }))
    expect(patchDelivery).toHaveBeenCalledWith('p1', 'wi-1', { parentWorkItemId: null }, 'tok')
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith({ parentWorkItemId: null }))
  })

  it('offers no Clear for an item without a parent', () => {
    setup()
    expect(screen.queryByRole('button', { name: 'Clear parent' })).not.toBeInTheDocument()
  })

  it('shows the loop message on a 409 and leaves the parent unchanged', async () => {
    patchDelivery.mockRejectedValue(Object.assign(new Error('cycle'), { status: 409, detail: 'Cannot make that item the parent' }))
    const { user, onChanged } = setup('prd-y')
    await user.click(screen.getByRole('combobox', { name: 'Set parent' }))
    await user.click(await screen.findByRole('option', { name: /COND-9/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('A Work Item cannot be placed under its own child')
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('says the Work Item was not found on a 404', async () => {
    patchDelivery.mockRejectedValue(Object.assign(new Error('nf'), { status: 404 }))
    const { user, onChanged } = setup()
    await user.click(screen.getByRole('combobox', { name: 'Set parent' }))
    await user.click(await screen.findByRole('option', { name: /COND-9/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('not found in this Workspace')
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('in a Workspace of 1,000 Work Items asks the server per query and shows at most 20', async () => {
    const all = Array.from({ length: 1000 }, (_, i) => ({ id: `w${i + 100}`, displayId: `COND-${i + 100}`, title: `Item ${i + 100}` }))
    apiGet.mockImplementation(async (url: string) => {
      const p = new URL(url, 'http://x').searchParams
      const q = (p.get('q') ?? '').toLowerCase()
      return all.filter((i) => !q || i.title.toLowerCase().includes(q)).slice(0, Number(p.get('limit')))
    })
    const { user } = setup()
    await user.click(screen.getByRole('combobox', { name: 'Set parent' }))
    expect(await screen.findAllByRole('option')).toHaveLength(20)

    await user.type(screen.getByRole('combobox', { name: 'Set parent' }), 'Item 999')
    await waitFor(() => expect(lastSearch().get('q')).toBe('Item 999'))
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1))
    // One request when it opened, one for the settled query: no request per keystroke.
    expect(apiGet).toHaveBeenCalledTimes(2)
  })

  it('says when nothing matches', async () => {
    apiGet.mockResolvedValue([])
    const { user } = setup()
    await user.type(screen.getByRole('combobox', { name: 'Set parent' }), 'zzz')
    expect(await screen.findByText('No matching Work Items')).toBeInTheDocument()
  })
})
