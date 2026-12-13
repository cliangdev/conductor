const P = '/app/projects/proj-1'

/** The pages that exercise every shared primitive. Used by the visual and a11y suites (API mocked in the browser). */
export const PAGES = [
  { name: 'issues-list', url: `${P}/engineering/issues`, ready: 'COND-3' }, // PageHeader, ListToolbar, FilterPills, grid
  { name: 'work-item-detail', url: `${P}/engineering/issues/COND-1`, ready: 'Goals' }, // Tabs, ResizableSplit, ReviewBar, CommentableDocument
  { name: 'workflow-runs', url: `${P}/workflows/wf-1/runs`, ready: 'run-4' }, // table
  { name: 'settings-members-invite', url: `${P}/settings/members`, ready: 'Sam Reviewer' }, // Modal via invite
  { name: 'marketing-insights', url: `${P}/marketing/insights`, ready: 'By platform' }, // tables, charts
] as const

export type PageSpec = (typeof PAGES)[number]
