import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ResponsiveTable, type ResponsiveColumn } from './responsive-table'

const isDesktop = vi.hoisted(() => ({ value: true }))
vi.mock('@/lib/useBreakpoint', () => ({ useIsDesktop: () => isDesktop.value }))

interface Row { id: string; name: string; status: string; owner: string }
const rows: Row[] = [
  { id: '1', name: 'Alpha', status: 'Live', owner: 'Ann' },
  { id: '2', name: 'Beta', status: 'Draft', owner: 'Bob' },
]

function setup(extra: { mobile?: 'cards' | 'scroll'; onRowClick?: (r: Row) => void; onAct?: () => void } = {}) {
  const columns: ResponsiveColumn<Row>[] = [
    { key: 'name', role: 'primary', render: (r) => r.name },
    { key: 'status', role: 'badge', render: (r) => <span>{r.status}</span> },
    { key: 'owner', header: 'Owner', role: 'meta', render: (r) => r.owner },
    { key: 'act', role: 'actions', render: (r) => <button onClick={extra.onAct}>Run {r.name}</button> },
  ]
  return render(
    <ResponsiveTable rows={rows} rowKey={(r) => r.id} columns={columns} mobile={extra.mobile} onRowClick={extra.onRowClick}>
      <table><tbody>{rows.map((r) => <tr key={r.id}><td>{r.name}</td></tr>)}</tbody></table>
    </ResponsiveTable>,
  )
}

describe('ResponsiveTable', () => {
  beforeEach(() => { isDesktop.value = true })

  it('renders only the untouched table at md and up', () => {
    const { container } = setup()
    expect(container.querySelector('table')).toBeInTheDocument()
    expect(screen.queryAllByTestId('responsive-card')).toHaveLength(0)
    expect(container.firstElementChild?.tagName).toBe('TABLE')
  })

  it('renders one card per row below md with primary, badge, meta and actions', () => {
    isDesktop.value = false
    const { container } = setup()
    expect(container.querySelector('table')).not.toBeInTheDocument()
    expect(screen.getAllByTestId('responsive-card')).toHaveLength(2)
    expect(screen.getByText('Alpha')).toBeInTheDocument()
    expect(screen.getByText('Live')).toBeInTheDocument()
    expect(screen.getAllByText('Owner')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Run Beta' })).toBeInTheDocument()
  })

  it('card tap navigates but actions do not bubble to the row handler', () => {
    isDesktop.value = false
    const onRowClick = vi.fn()
    const onAct = vi.fn()
    setup({ onRowClick, onAct })
    fireEvent.click(screen.getByText('Alpha'))
    expect(onRowClick).toHaveBeenCalledWith(rows[0])
    fireEvent.click(screen.getByRole('button', { name: 'Run Alpha' }))
    expect(onAct).toHaveBeenCalledTimes(1)
    expect(onRowClick).toHaveBeenCalledTimes(1)
  })

  it('scroll mode keeps the table inside a contained scroller below md', () => {
    isDesktop.value = false
    const { container } = setup({ mobile: 'scroll' })
    const scroller = container.firstElementChild as HTMLElement
    expect(scroller).toHaveClass('overflow-x-auto', 'max-w-full')
    expect(scroller.querySelector('table')).toBeInTheDocument()
    expect(screen.queryAllByTestId('responsive-card')).toHaveLength(0)
  })
})
