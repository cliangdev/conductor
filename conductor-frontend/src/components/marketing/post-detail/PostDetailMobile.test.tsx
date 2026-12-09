import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PostHeaderActions } from './PostHeaderActions'
import { DestinationRow } from '@/components/marketing/destinations/DestinationRow'
import type { DestinationRowModel } from '@/components/marketing/destinations/model'
import { TikTokConsentCheckbox } from '@/components/marketing/TikTokConsentStep'
import { TimeZonePicker } from '@/components/ui/time-zone-picker'

vi.mock('@/components/marketing/destinations/DestinationsPanel', () => ({ DestinationsPanel: () => <div /> }))
vi.mock('./PostContentSection', () => ({ PostContentSection: () => <div /> }))
vi.mock('@/components/workitems/WorkItemScheduleField', () => ({ WorkItemScheduleField: () => <div /> }))

const readiness = { kind: 'ready' } as never

function actions(over = {}) {
  return {
    readiness,
    reviewerActs: true,
    reviewSubmitting: false,
    gateReady: true,
    onApprove: vi.fn(),
    onRequestChanges: vi.fn(),
    menu: null,
    sandboxTikTok: false,
    ...over,
  }
}

afterEach(() => {
  document.documentElement.style.removeProperty('--review-bar-h')
})

describe('Post detail on phones (AC-P0-4.2)', () => {
  it('publishes the fixed bar height without clobbering another pinned bar when it unmounts', async () => {
    const { registerPinnedBar } = await import('@/lib/pinnedBars')
    const other = registerPinnedBar({ fixed: false })
    other.update(90)
    const { unmount } = render(<PostHeaderActions {...actions()} />)
    expect(document.documentElement.style.getPropertyValue('--fixed-bar-h')).toBe('0px')
    unmount()
    expect(document.documentElement.style.getPropertyValue('--review-bar-h')).toBe('90px')
    expect(document.documentElement.style.getPropertyValue('--fixed-bar-h')).toBe('')
    other.release()
  })

  it('pins Approve / Request changes to the bottom below md and both call the API handlers', async () => {
    const props = actions()
    render(<PostHeaderActions {...props} />)
    const bar = screen.getByTestId('post-review-actions')
    expect(bar.className).toContain('max-md:fixed')
    expect(bar.className).toContain('max-md:bottom-0')
    expect(bar.className).toContain('max-md:inset-x-0')
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }))
    await userEvent.click(screen.getByRole('button', { name: 'Request changes' }))
    expect(props.onApprove).toHaveBeenCalled()
    expect(props.onRequestChanges).toHaveBeenCalled()
  })

  it('shows the sandbox notice in the wrapping header, not the pinned bar, when a TikTok Sandbox destination is selected (AC-P0-4.3)', () => {
    render(<PostHeaderActions {...actions({ sandboxTikTok: true })} />)
    const notice = screen.getByTestId('sandbox-notice')
    expect(notice.textContent).toBe(
      'TikTok keeps sandbox posts private: only the sandbox’s target users can see them.',
    )
    expect(notice.className).toContain('max-sm:basis-full')
    expect(screen.getByTestId('post-review-actions').contains(notice)).toBe(false)
  })

  it('shows no sandbox notice otherwise', () => {
    render(<PostHeaderActions {...actions()} />)
    expect(screen.queryByTestId('sandbox-notice')).toBeNull()
  })

  it('does not pin anything for a viewer who is not the reviewer', () => {
    render(<PostHeaderActions {...actions({ reviewerActs: false })} />)
    expect(screen.queryByTestId('post-review-actions')).toBeNull()
  })

  it('leaves bottom padding to the page wrapper (one place) and keeps no fixed width wider than 375px', async () => {
    const { PostDetailBody } = await import('./PostDetailBody')
    render(
      <PostDetailBody
        projectId="p"
        workItemId="w"
        token="t"
        status="IN_REVIEW"
        canEdit
        assets={[]}
        destinations={{ summary: { published: 0 } } as never}
        onCaptionSaved={() => {}}
        onAssetsChanged={() => {}}
        onScheduleChanged={() => {}}
      />,
    )
    const body = screen.getByTestId('post-detail-body')
    expect(body.className).not.toContain('--review-bar-h')
    expect(body.className).not.toContain('--fixed-bar-h')
    expect(body.className).toContain('min-w-0')
  })

  it('keeps the time zone list inside a 375px viewport', async () => {
    const original = window.innerWidth
    window.innerWidth = 375
    const rect = { left: 300, right: 360, top: 100, bottom: 130, width: 60, height: 30, x: 300, y: 100, toJSON() {} }
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect)
    render(<TimeZonePicker value="UTC" onChange={() => {}} />)
    await userEvent.click(screen.getByRole('button', { name: 'Change' }))
    const list = screen.getByRole('listbox')
    const left = parseFloat(list.style.left)
    const width = parseFloat(list.style.width)
    expect(left).toBeGreaterThanOrEqual(0)
    expect(left + width).toBeLessThanOrEqual(375)
    window.innerWidth = original
    vi.restoreAllMocks()
  })
})

describe('TikTok consent on phones (AC-P0-4.3)', () => {
  it('completes consent from the checkbox', async () => {
    const onChange = vi.fn()
    render(
      <TikTokConsentCheckbox given={false} unresolved={false} anyPaidPartnership={false} onChange={onChange} />,
    )
    await userEvent.click(screen.getByRole('checkbox'))
    expect(onChange).toHaveBeenCalledWith(true)
  })
})

describe('Failed destination on phones (AC-P0-4.4)', () => {
  it('shows a Retry action that calls the retry handler', async () => {
    const onRetry = vi.fn()
    const row = {
      key: 'facebook:c1',
      option: { platform: 'facebook', label: 'Acme', connectionId: 'c1' },
      checked: true,
      settled: false,
      unhealthy: false,
      manual: false,
      customized: false,
      blockers: [],
      warnings: [],
      effectiveAssets: [],
      action: 'retry',
      target: { state: 'FAILED' },
    } as unknown as DestinationRowModel
    render(
      <ul>
        <DestinationRow
          row={row}
          mode="outcome"
          expanded={false}
          hasDetails={false}
          detailsId="d"
          retrying={false}
          onToggle={() => {}}
          onExpand={() => {}}
          onRetry={onRetry}
          onMarkPublished={() => {}}
        />
      </ul>,
    )
    await userEvent.click(screen.getByRole('button', { name: /Retry/ }))
    expect(onRetry).toHaveBeenCalled()
  })
})
