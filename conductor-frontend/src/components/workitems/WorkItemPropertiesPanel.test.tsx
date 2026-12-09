import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('@/lib/api', () => ({
  apiGet: vi.fn().mockResolvedValue([]),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiDelete: vi.fn(),
  apiErrorMessage: (_e: unknown, fallback: string) => fallback,
}))
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ accessToken: 'tok', user: { id: 'u1' } }) }))
vi.mock('@/components/issues/StatusDropdown', () => ({ StatusDropdown: () => <div /> }))
vi.mock('@/components/workitems/WorkItemTagsField', () => ({ WorkItemTagsField: () => <div /> }))
vi.mock('@/components/workitems/WorkItemScheduleField', () => ({ WorkItemScheduleField: () => <div /> }))
vi.mock('@/components/workitems/plan/HealthSection', () => ({ HealthSection: () => <div>Health</div> }))

import { WorkItemPropertiesPanel } from './WorkItemPropertiesPanel'
import type { WorkItemProperty } from '@/types/workItem'

function renderPanel(extra: { properties?: Set<WorkItemProperty>; showSchedule?: boolean }) {
  render(
    <WorkItemPropertiesPanel
      projectId="p1"
      issueId="wi-1"
      status="DRAFT"
      canEdit={false}
      token="t"
      workflowSlug="W"
      onStatusChanged={vi.fn()}
      members={[]}
      onAssigneeChanged={vi.fn()}
      reviewActive={false}
      reviewers={[]}
      reviews={[]}
      canManage={false}
      assignableReviewers={[]}
      onAssignReviewer={vi.fn()}
      onUnassignReviewer={vi.fn()}
      assets={[]}
      onScheduleChanged={vi.fn()}
      tags={[]}
      knownTags={[]}
      onTagsChanged={vi.fn()}
      delivery={{}}
      onDeliveryChanged={vi.fn()}
      {...extra}
    />
  )
}

describe('WorkItemPropertiesPanel properties', () => {
  it('a PRD-like set hides Schedule but keeps Priority', () => {
    renderPanel({ properties: new Set(['priority', 'milestone', 'appetite', 'health', 'parent', 'dependencies']) })
    expect(screen.queryByText('Schedule')).not.toBeInTheDocument()
    expect(screen.getByText('Priority')).toBeInTheDocument()
    expect(screen.getByText('Status')).toBeInTheDocument()
    expect(screen.getByText('Assignee')).toBeInTheDocument()
  })

  it('a Post-like set on a publishing page hides the delivery sections and the sidebar Schedule', () => {
    renderPanel({ properties: new Set(['schedule']), showSchedule: false })
    expect(screen.queryByText('Schedule')).not.toBeInTheDocument()
    expect(screen.queryByText('Priority')).not.toBeInTheDocument()
    expect(screen.queryByText('Milestone')).not.toBeInTheDocument()
    expect(screen.getByText('Tags')).toBeInTheDocument()
  })

  it('shows Schedule when declared and the page does not own it', () => {
    renderPanel({ properties: new Set(['schedule']) })
    expect(screen.getByText('Schedule')).toBeInTheDocument()
  })

  it('without a properties set shows today\'s sections', () => {
    renderPanel({})
    expect(screen.getByText('Schedule')).toBeInTheDocument()
    expect(screen.getByText('Priority')).toBeInTheDocument()
    expect(screen.getByText('Milestone')).toBeInTheDocument()
  })
})
