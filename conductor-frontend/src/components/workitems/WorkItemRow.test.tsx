import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { WorkItemRow } from './WorkItemRow'
import type { IssueWithReviewers } from './listTypes'

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}))

const issue = {
  id: 'w1',
  displayId: 'ENG-1',
  title: 'Thing',
  status: 'DRAFT',
  type: 'PRD',
  reviewers: [],
  externalLinks: [
    { url: 'https://github.com/a/b/pull/1', type: 'github_pr' },
    { url: 'https://github.com/a/b/pull/2', type: 'github_pr' },
  ],
} as unknown as IssueWithReviewers

function renderRow(publishing: boolean) {
  return render(
    <WorkItemRow
      issue={issue}
      projectId="p1"
      slug="issues"
      detailArea="engineering"
      noun="Issue"
      canEdit={false}
      accessToken=""
      members={[]}
      selected={false}
      focused={false}
      publishing={publishing}
      onStatusChanged={() => {}}
      onAssigneeChanged={() => {}}
      onReviewersChanged={() => {}}
      onRowFocus={() => {}}
      statusTriggerRef={() => {}}
      assigneeTriggerRef={() => {}}
      rowLinkRef={() => {}}
    />
  )
}

const external = () => screen.queryAllByRole('link').filter((a) => a.getAttribute('target') === '_blank')

describe('WorkItemRow external links', () => {
  it('shows no outward links on a non-publishing row', () => {
    renderRow(false)
    expect(external()).toHaveLength(0)
  })

  it('still shows them on a publishing (Post) row', () => {
    renderRow(true)
    expect(external()).toHaveLength(2)
  })
})
