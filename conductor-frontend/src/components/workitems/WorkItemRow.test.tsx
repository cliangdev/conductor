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

function renderRow(publishing: boolean, item: IssueWithReviewers = issue) {
  return render(
    <WorkItemRow
      issue={item}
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

const post = {
  ...issue,
  externalLinks: [
    { url: 'https://instagram.com/p/1', type: 'instagram_post' },
    { url: 'https://www.tiktok.com/@a/video/2', type: 'tiktok_post' },
  ],
} as unknown as IssueWithReviewers

describe('WorkItemRow external links', () => {
  it("shows no arrows for an Issue's pull requests", () => {
    renderRow(false)
    expect(external()).toHaveLength(0)
  })

  it('shows a Post its live-post links', () => {
    renderRow(true, post)
    expect(external()).toHaveLength(2)
  })

  it('shows live-post links before the Workflow view has loaded (publishing still false)', () => {
    renderRow(false, post)
    expect(external()).toHaveLength(2)
  })
})
