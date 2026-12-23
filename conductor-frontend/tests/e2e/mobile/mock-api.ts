import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { BrowserContext, Page, Route } from '@playwright/test'
import { FIXTURE_IDS } from '../routes.manifest'

/** Must equal NEXT_PUBLIC_API_URL at build time; the host does not exist, every call is answered here. */
export const MOCK_API_ORIGIN = 'http://api.mock.test'

const NOW = '2026-12-01T10:00:00.000Z'
const PID = FIXTURE_IDS.projectId

export const USER = { id: 'user-1', name: 'Pat Example', email: 'pat@example.com', avatarUrl: null, displayName: 'Pat' }
const PROJECT = { id: PID, name: 'Acme Workspace', description: 'Mock workspace', createdAt: NOW, updatedAt: NOW }

type Rule = [RegExp, unknown | ((m: RegExpMatchArray) => unknown)]

const WORKFLOW_DTO = {
  id: 'wf-issues', projectId: PID, name: 'Issue', slug: 'ENGINEERING', noun: 'Issue', area: 'engineering',
  enabled: true, kind: 'LIFECYCLE', sidebarEnabled: true, state: 'PUBLISHED', version: 1, workItemCount: 4,
  definition: {}, createdAt: NOW, updatedAt: NOW,
}

const MARKETING_DTO = { ...WORKFLOW_DTO, id: 'wf-posts', name: 'Post', slug: 'MARKETING', noun: 'Post', area: 'marketing', workItemCount: 0 }

const MARKETING_VIEW = {
  slug: 'MARKETING', noun: 'Post', area: 'MARKETING', defaultView: 'list', version: 1,
  types: ['POST'], assetTypes: ['instagram_post', 'tiktok_post'],
  statuses: [
    { id: 'DRAFT', label: 'Draft', category: 'open', initial: true },
    { id: 'IN_REVIEW', label: 'In review', category: 'in_progress' },
    { id: 'SCHEDULED', label: 'Scheduled', category: 'in_progress' },
    { id: 'PUBLISHED', label: 'Published', category: 'terminal', terminal: true },
  ],
  transitions: [
    { from: 'DRAFT', to: 'IN_REVIEW', label: 'Request review' },
    { from: 'IN_REVIEW', to: 'SCHEDULED', label: 'Approve', requiresReview: true, reviewOutcomes: ['approve', 'request_changes'] },
    { from: 'SCHEDULED', to: 'PUBLISHED', label: 'Publish' },
  ],
}

const group = (key: string, posts: number, views: number, engagementRate: number) => ({
  key, label: key, posts, views, likes: Math.round(views / 20), comments: Math.round(views / 100),
  shares: Math.round(views / 200), saves: Math.round(views / 50), engagementRate, medianViews: Math.round(views / posts),
})
const topPost = (i: number, platform: string, views: number) => ({
  workItemId: `post-${i}`, displayId: `POST-${i}`, title: `Weeknight pasta reel ${i}`, workflowSlug: 'MARKETING',
  targetId: `t-${i}`, platform, format: 'reel', accountLabel: '@acme', firedAt: NOW, views, likes: views / 20,
  comments: 12, shares: 8, saves: 30, engagementRate: 0.06, observedAt: NOW,
})
const INSIGHTS = {
  window: { from: '2026-11-01', to: '2026-12-01', days: 30 },
  totals: group('all', 12, 48200, 0.052),
  byPlatform: [group('instagram', 7, 30100, 0.061), group('tiktok', 5, 18100, 0.04)],
  byFormat: [group('reel', 9, 41000, 0.055), group('image', 3, 7200, 0.03)],
  byHour: [group('18', 4, 20000, 0.06), group('9', 3, 9000, 0.04)],
  byWeekday: [group('Tue', 3, 15000, 0.06), group('Sat', 4, 22000, 0.05)],
  topPosts: [topPost(1, 'instagram', 12400), topPost(2, 'tiktok', 9800)],
  bottomPosts: [topPost(3, 'tiktok', 310)],
  movers: [{ metric: 'views', current: 48200, previous: 40100, deltaPct: 20.2 }, { metric: 'engagementRate', current: 0.052, previous: 0.057, deltaPct: -8.8 }],
  coverage: { platforms: ['instagram', 'tiktok'], notes: [] },
  creatives: [],
}

const WORKFLOW_VIEW = {
  slug: 'ENGINEERING', noun: 'Issue', area: 'ENGINEERING', defaultView: 'list', version: 1,
  types: ['ISSUE', 'PRD'],
  statuses: [
    { id: 'OPEN', label: 'Open', category: 'open', initial: true },
    { id: 'IN_PROGRESS', label: 'In progress', category: 'in_progress' },
    { id: 'IN_REVIEW', label: 'In review', category: 'in_progress' },
    { id: 'DONE', label: 'Done', category: 'terminal', terminal: true },
  ],
  transitions: [
    { from: 'OPEN', to: 'IN_PROGRESS', label: 'Start' },
    { from: 'IN_PROGRESS', to: 'IN_REVIEW', label: 'Request review', requiresReview: false },
    { from: 'IN_REVIEW', to: 'DONE', label: 'Approve', requiresReview: true, reviewOutcomes: ['approve', 'request_changes', 'comment'] },
  ],
}

const ASSIGNEE = { userId: 'user-1', name: 'Pat Example', avatarUrl: null }
const ISSUES = [
  ['COND-1', 'Mobile-friendly Conductor UI', 'PRD', 'IN_REVIEW'],
  ['COND-2', 'Fix sidebar flicker on project switch', 'ISSUE', 'IN_PROGRESS'],
  ['COND-3', 'Add CSV export to the members page', 'ISSUE', 'OPEN'],
  ['COND-4', 'Retire the legacy settings route', 'ISSUE', 'DONE'],
].map(([displayId, title, type, status], i) => ({
  id: `wi-${i + 1}`, projectId: PID, displayId, sequenceNumber: i + 1, title, type, status, workflow: 'ENGINEERING',
  createdAt: NOW, updatedAt: NOW, unresolvedCommentCount: i === 0 ? 2 : 0, assignee: i % 2 === 0 ? ASSIGNEE : null,
  createdBy: 'user-2', reviewers: i === 0 ? [{ userId: 'user-2', name: 'Sam Reviewer' }] : [], tags: [],
}))

/** An Issue with no documents attached: the empty document state. */
export const EMPTY_DOCS_ITEM = {
  ...ISSUES[0], id: 'wi-10', displayId: 'COND-10', sequenceNumber: 10, title: 'Spec the export flow', unresolvedCommentCount: 0,
}

/** An Issue with several documents, long names among them: the per-tab menu and the "+N more" fit. */
export const TAB_MENU_ITEM = {
  ...ISSUES[0], id: 'wi-11', displayId: 'COND-11', sequenceNumber: 11, title: 'Plan the export flow', unresolvedCommentCount: 0,
}
export const TAB_MENU_DOCS = [
  'prd.md', 'notes.md', 'architecture-overview.md', 'data-model.md', 'wireframes.html', 'curator-spec.md', 'meeting-notes-2026-12.md',
].map((filename, i) => ({ id: `doc-tm-${i}`, filename, contentType: filename.endsWith('.html') ? 'text/html' : 'text/markdown' }))

/** A Work Item awaiting review where the signed-in user is the assigned reviewer. */
export const REVIEW_ITEM = {
  ...ISSUES[0], id: 'wi-5', displayId: 'COND-5', sequenceNumber: 5, title: 'Review me: phone checkout copy',
  type: 'ISSUE', status: 'IN_REVIEW', unresolvedCommentCount: 0, assignee: null, createdBy: 'user-2',
  description: 'Copy for the phone checkout.', reviewers: [{ userId: 'user-1', name: 'Pat Example' }],
}
/** In review, with Sam's earlier approval stale: prd.html changed from version 4 to 5 after he approved it. */
export const STALE_ITEM = {
  ...ISSUES[0], id: 'wi-7', displayId: 'COND-7', sequenceNumber: 7, title: 'Checkout redesign PRD',
  type: 'ISSUE', status: 'IN_REVIEW', unresolvedCommentCount: 0, assignee: null, createdBy: 'user-1',
  description: 'Redesign of the checkout flow.', reviewers: [{ userId: 'user-2', name: 'Sam Reviewer' }],
}
/** A task with no parent and no reviewers, for the parent picker specs (COND-175). */
export const PARENT_PICKER_ITEM = {
  ...ISSUES[1], id: 'wi-8', displayId: 'COND-8', sequenceNumber: 8, title: 'Wire the checkout button',
  type: 'ISSUE', status: 'IN_PROGRESS', unresolvedCommentCount: 0, assignee: null, createdBy: 'user-1',
  description: 'Hook the button up.', reviewers: [],
}
export const STALE_REVIEW = {
  reviewerId: 'user-2', name: 'Sam Reviewer', verdict: 'APPROVED', body: 'Looks good.', submittedAt: NOW,
  current: true, stale: true,
  changedDocuments: [{ documentId: 'doc-stale', filename: 'prd.html', change: 'changed', fromVersion: 4, toVersion: 5 }],
}
export const REVIEW_DOC_ID = 'doc-review'
export const REVIEW_DOC_TEXT = 'Checkout must finish in three taps on a phone.'

/** A Post awaiting approval, with the signed-in user as its reviewer and one destination. */
export const POST_ITEM = {
  id: 'post-9', projectId: PID, displayId: 'POST-9', sequenceNumber: 9, title: 'Weeknight pasta reel', type: 'POST',
  status: 'IN_REVIEW', workflow: 'MARKETING', createdAt: NOW, updatedAt: NOW, unresolvedCommentCount: 0, assignee: null,
  createdBy: 'user-2', reviewers: [{ userId: 'user-1', name: 'Pat Example' }], tags: [],
  description: 'Ten minute pasta, one pan.', scheduledFor: null, scheduleTimezone: null,
}
const POST_TARGET = {
  id: 'tgt-1', workItemId: 'post-9', platform: 'instagram', connectorId: 'instagram', connectionId: 'conn-ig', label: '@acme',
  lane: 'AUTO', state: 'PENDING', format: 'feed', effectiveAssetIds: [], effectiveCaption: 'Ten minute pasta, one pan.',
}
const POST_TARGET_OPTION = { platform: 'instagram', connectorId: 'instagram', connectionId: 'conn-ig', label: '@acme', lane: 'AUTO', healthStatus: 'OK' }
const POST_PREFLIGHT = {
  publishing: true, ready: true, blockers: [], warnings: [],
  nextTransition: { to: 'SCHEDULED', label: 'Approve', requiresReview: true },
  consent: { required: false, verdict: 'NOT_REQUIRED' },
  review: { gated: true, assignedReviewers: 1, satisfied: false },
}

const PRD_MARKDOWN = [
  '# Mobile-friendly Conductor UI', '', 'Read and act on Conductor from a phone at 375px.', '',
  '## Goals', '', '- Every page fits without sideways scrolling', '- Review and approve from a phone', '',
  '## Scope', '', 'Editors stay desktop-only. The shell, lists and detail pages become responsive.',
].join('\n')

/**
 * Version history of wi-1's prd.md (newest first): the current version, a named one, a sitting of three saves by
 * one agent (folded into one row), a version whose text is gone, and the first one.
 */
const HISTORY_AUTHOR = (userId: string | null, label: string) => ({ userId, label })
const hv = (number: number, createdAt: string, author: { userId: string | null; label: string }, extra: Record<string, unknown> = {}) => ({
  number, author, source: author.userId ? 'web' : 'agent', sizeBytes: 600 + number * 40, createdAt, contentHash: `hash${number}`, ...extra,
})
const PAT = HISTORY_AUTHOR('user-1', 'Pat Example')
const SAM = HISTORY_AUTHOR('user-2', 'Sam Reviewer')
const RELEASE = HISTORY_AUTHOR(null, 'Release agent')
export const PRD_VERSIONS = [
  hv(7, '2026-12-08T09:40:00.000Z', PAT),
  hv(6, '2026-12-08T08:15:00.000Z', SAM, { name: 'Approved for build' }),
  hv(5, '2026-12-07T16:09:00.000Z', RELEASE),
  hv(4, '2026-12-07T16:05:00.000Z', RELEASE),
  hv(3, '2026-12-07T16:02:00.000Z', RELEASE),
  hv(2, '2026-12-06T11:30:00.000Z', PAT, { unavailableReason: 'This version deleted the document, so there is no text to show.' }),
  hv(1, '2026-12-05T10:00:00.000Z', PAT),
]
const prdVersionText = (n: number) => n === 7 ? PRD_MARKDOWN : `${PRD_MARKDOWN}\n\nDraft ${n}: an earlier wording of the scope.`

const RUNS = [
  ['run-1', 'SUCCESS', 'MANUAL'], ['run-2', 'FAILED', 'SCHEDULE'], ['run-3', 'SUCCESS', 'WEBHOOK'], ['run-4', 'RUNNING', 'MANUAL'],
].map(([id, status, triggerType], i) => ({
  id, workflowId: 'wf-1', triggerType, status, startedAt: `2026-12-0${i + 1}T09:00:00.000Z`,
  completedAt: status === 'RUNNING' ? undefined : `2026-12-0${i + 1}T09:04:00.000Z`,
}))


// --- Fixtures for pages that crashed on empty data (project home plans, agents, memory, marketing, runs) ---

const MILESTONES = [
  { id: 'ms-1', projectId: PID, name: 'Mobile-friendly Conductor UI GA', description: 'Phone read-and-act', targetOn: '2027-01-07', state: 'OPEN', sortOrder: 1, progress: { topLevelTotal: 4, topLevelDone: 1, leafTotal: 25, leafDone: 16 }, createdAt: NOW, updatedAt: NOW },
  { id: 'ms-2', projectId: PID, name: 'Q1 tidy-up of legacy settings routes and redirects', targetOn: '2027-03-31', state: 'OPEN', sortOrder: 2, progress: { topLevelTotal: 2, topLevelDone: 0, leafTotal: 6, leafDone: 1 }, createdAt: NOW, updatedAt: NOW },
]
const deliverySummary = (i: number, title: string, status: string, extra: Record<string, unknown> = {}) => ({
  id: `wi-${i}`, displayId: `COND-${i}`, title, type: i === 1 ? 'PRD' : 'ISSUE', status, statusLabel: status.replace('_', ' ').toLowerCase(),
  workflow: 'ENGINEERING', priority: i % 2 ? 'P1' : 'P2', milestoneId: 'ms-1', milestoneName: MILESTONES[0].name,
  appetite: '2w', appetiteDays: 14, createdAt: NOW, startedAt: NOW, blockedByCount: 0, ...extra,
})
const deliveryActive = (i: number, title: string, status: string, health: 'ON_TRACK' | 'AT_RISK' | 'OFF_TRACK', percent: number) => ({
  item: deliverySummary(i, title, status),
  progress: { total: 25, done: Math.round(percent / 4), percent, criteriaTotal: 12, criteriaMet: Math.round(percent / 10) },
  health: { health, note: 'Tracking the plan; one review still open.', updatedAt: NOW, stale: false, atRisk: health !== 'ON_TRACK', pendingDraft: null },
  forecast: { state: 'OK', mode: 'THROUGHPUT', remaining: 9, samples: 6, needed: 2, weeklyThroughputMedian: 5, p50Date: '2027-01-05', p85Date: '2027-01-12', appetiteEndsOn: '2027-01-07', appetiteFit: 'TIGHT', milestoneFit: 'FITS' },
  signals: { blocked: false, blockedBy: [], ready: true, stale: false, needsInput: false },
})
const DELIVERY_OVERVIEW = {
  activeItems: [
    deliveryActive(1, 'Mobile-friendly Conductor UI', 'IN_REVIEW', 'ON_TRACK', 64),
    deliveryActive(2, 'Fix sidebar flicker on project switch when switching between very long workspace names', 'IN_PROGRESS', 'AT_RISK', 30),
    deliveryActive(3, 'Add CSV export to the members page', 'OPEN', 'OFF_TRACK', 5),
  ],
  milestones: MILESTONES,
  attention: {
    blocked: [deliverySummary(3, 'Add CSV export to the members page', 'OPEN', { blockedByCount: 1 })],
    stale: [deliverySummary(2, 'Fix sidebar flicker on project switch when switching between very long workspace names', 'IN_PROGRESS')],
    needsInput: [deliverySummary(1, 'Mobile-friendly Conductor UI', 'IN_REVIEW')],
  },
}

const AGENT = {
  id: 'agent-1', projectId: PID, name: 'Knowledge librarian for the whole product wiki', slug: 'knowledge-librarian',
  description: 'Keeps the wiki current from ingested sources, merging duplicates and flagging stale pages for a person to review.',
  provider: 'anthropic', model: null, systemPrompt: 'You maintain the wiki.', config: { temperature: 0.2, maxTokens: 4096, maxToolTurns: 12, addressable: true },
  toolIds: ['conductor:search_pages', 'conductor:write_page'], state: 'ACTIVE', avatarEmoji: '📚', avatarColor: 'blue',
  isDefault: true, addressable: true, tag: 'system', createdAt: NOW, updatedAt: NOW,
}
const AGENTS = [
  AGENT,
  { ...AGENT, id: 'agent-2', name: 'Release notes writer', slug: 'release-notes', description: null, isDefault: false, addressable: false, state: 'DRAFT', avatarEmoji: '📝', avatarColor: 'green', tag: null },
]

const MEMORY_TYPES = ['fact', 'decision', 'preference', 'event'] as const
const MEMORIES = Array.from({ length: 8 }, (_, i) => ({
  id: `mem-${i + 1}`,
  content: i % 3 === 0
    ? 'The team decided that phone layouts keep editors desktop-only, and that every list below the md breakpoint becomes a card stack with the status badge on the first line.'
    : `Reviewers prefer short summaries (${i + 1}); Sam approves on Tuesdays.`,
  type: MEMORY_TYPES[i % 4], status: i === 7 ? 'superseded' : i % 2 ? 'raw' : 'active', importance: 3 + (i % 6),
  agentId: i % 2 ? 'agent-1' : null, sourceConversationId: null, validFrom: NOW, validTo: i === 7 ? NOW : null, supersededBy: null,
  promotedAt: null, accessCount: i, lastAccessedAt: NOW, createdAt: NOW,
}))

const overviewMetric = (metric: string, label: string, unit: string, value: number, previous: number) => ({
  metric, label, unit, goodDirection: 'UP', value, previous, change: value - previous, changePct: (value - previous) / previous,
  noise: false, aggregation: 'SUM', status: 'ON_TRACK', missPct: 0, sampleSize: 120, definition: { source: 'Platform report', numerator: metric },
  target: null, series: Array.from({ length: 7 }, (_, d) => ({ day: `2026-11-${String(24 + d).padStart(2, '0')}`, value: Math.round(value / 7) + d })),
})
const overviewChannel = (channel: string, label: string, status: string, metrics: unknown[]) => ({
  channel, label, status, lastFetchedAt: NOW, dataCompleteThrough: '2026-11-30', noDataYet: false, targetsEditable: true,
  mismatches: [], partial: false, connections: status === 'LIVE' ? [{ id: `conn-${channel}`, connectorId: channel.toLowerCase(), name: `${label} connection`, status: 'LIVE' }] : [],
  connectHint: status === 'NOT_CONNECTED' ? { connectors: [{ connectorId: 'ga4', name: 'Google Analytics 4' }] } : null, metrics,
})
const MARKETING_OVERVIEW = {
  window: { from: '2026-11-03', to: '2026-11-30', dataCompleteThroughMin: '2026-11-30', previousFrom: '2026-10-06', previousTo: '2026-11-02' },
  funnel: [
    { key: 'visits', label: 'Website visits', value: 18200, previous: 15100, change: 3100, source: 'GA4', path: 'WEB', available: true },
    { key: 'downloads', label: 'App downloads from the store listing', value: 1240, previous: 1010, change: 230, source: 'App Store Connect', path: 'STORE', conversionFromKey: 'visits', available: true },
    { key: 'activations', label: 'Activations', value: null, previous: null, source: 'Product metrics', path: 'PRODUCT', available: false, unavailableReason: 'Not connected' },
  ],
  funnelBasis: 'EVENT',
  channels: [
    overviewChannel('WEB', 'Website', 'LIVE', [overviewMetric('visitors', 'Visitors', 'COUNT', 18200, 15100), overviewMetric('signups', 'Sign-ups', 'COUNT', 410, 380)]),
    overviewChannel('SOCIAL', 'Social', 'LIVE', [overviewMetric('views', 'Views', 'COUNT', 48200, 40100), overviewMetric('engagement', 'Engagement rate', 'PERCENT', 0.052, 0.057)]),
    overviewChannel('SEARCH', 'Search', 'STALE', [overviewMetric('clicks', 'Clicks', 'COUNT', 2100, 2300)]),
    overviewChannel('ADS', 'Paid ads', 'NOT_CONNECTED', []),
    overviewChannel('PRODUCT', 'In-app', 'COMING_SOON', []),
  ],
}

const verificationRow = (metric: string, label: string, verdict: string, extra: Record<string, unknown> = {}) => ({
  channel: 'SOCIAL', metric, metricRef: `SOCIAL.${metric}`, label, unit: 'COUNT', definition: { source: 'Platform insights API', numerator: metric },
  windowFrom: '2026-11-03', windowTo: '2026-11-30', conductorValue: 48200, backend: null, platformRead: null, verdict,
  mismatch: false, readStale: false, trustNote: 'Only one source reports this metric.', ...extra,
})
const MARKETING_VERIFICATION = {
  window: { from: '2026-11-03', to: '2026-11-30' },
  rows: [
    verificationRow('views', 'Views', 'BOTH', {
      backend: { value: 48100, conductorValue: 48200, daysCompared: 28, source: 'Acme product metrics', from: '2026-11-03', to: '2026-11-30', matches: true },
      platformRead: { id: 'read-1', value: 48200, from: '2026-11-03', to: '2026-11-30', sourceName: 'Instagram Insights dashboard, Professional account', recordedAt: '2026-11-29T10:00:00.000Z', conductorValueOverReadDays: 48200, matches: true },
      trustNote: 'Every second source agrees.',
    }),
    verificationRow('installs', 'App installs reported by the store listing and the ads console', 'PLATFORM', {
      mismatch: true, readStale: true, conductorValue: 1240,
      platformRead: { id: 'read-2', value: 1010, from: '2026-11-03', to: '2026-11-30', sourceName: 'Apple Ads console', recordedAt: '2026-11-10T10:00:00.000Z', conductorValueOverReadDays: 1240, matches: false },
      trustNote: 'The platform read disagrees with every other source.',
    }),
    verificationRow('followers', 'Followers', 'UNCHECKED', { conductorValue: null }),
  ],
  summary: { both: 1, connector: 0, backend: 0, platform: 1, unchecked: 1, mismatched: 1, staleReads: 1 },
}

const RUN_YAML = `name: nightly
on:
  workflow_dispatch: {}
jobs:
  build:
    steps:
      - id: fetch
        type: http
        url: https://example.com/build
      - id: notify
        type: http
        url: https://example.com/notify
  report:
    needs: [build]
    steps:
      - id: summarise
        type: http
        url: https://example.com/summary
`
const RUN_DETAIL = {
  id: 'run-1', workflowId: 'wf-1', workflowYaml: RUN_YAML, triggerType: 'MANUAL', status: 'FAILED',
  startedAt: '2026-12-01T09:00:00.000Z', completedAt: '2026-12-01T09:04:00.000Z',
  jobs: [
    { id: 'job-1', jobId: 'build', status: 'SUCCESS', iteration: 1, startedAt: '2026-12-01T09:00:00.000Z', completedAt: '2026-12-01T09:02:00.000Z', steps: [
      { id: 'sr-1', stepId: 'fetch', stepName: 'Fetch the build artefacts from the release bucket', stepType: 'http', status: 'SUCCESS', log: 'GET https://example.com/build 200\n'.repeat(4), startedAt: NOW, completedAt: NOW },
      { id: 'sr-2', stepId: 'notify', stepName: 'notify', stepType: 'http', status: 'SUCCESS', log: 'ok', startedAt: NOW, completedAt: NOW },
    ] },
    { id: 'job-2', jobId: 'report', status: 'FAILED', iteration: 1, startedAt: '2026-12-01T09:02:00.000Z', completedAt: '2026-12-01T09:04:00.000Z', steps: [
      { id: 'sr-3', stepId: 'summarise', stepName: 'summarise', stepType: 'http', status: 'FAILED', errorReason: 'HTTP 502 from https://example.com/summary after 3 attempts', explanation: 'The summary endpoint was unavailable.', remediation: 'Retry the run once the endpoint is back.', startedAt: NOW, completedAt: NOW },
    ] },
  ],
}

const CLI_MANIFEST = {
  package: { name: '@cliangdev/conductor', version: '0.65.0', bin: 'conductor', installCommand: 'npm install -g @cliangdev/conductor' },
  commands: [
    { name: 'login', syntax: 'conductor login', description: 'Sign in to Conductor from the terminal.', category: 'auth' },
    { name: 'init', syntax: 'conductor init [--project <id>] [--force]', description: 'Install the Claude assets and link this directory to a workspace.', category: 'project', options: [
      { flag: '--project <id>', description: 'Workspace to link, skipping the picker' }, { flag: '--force', description: 'Overwrite existing Claude assets in this directory' },
    ] },
    { name: 'start', syntax: 'conductor start', description: 'Start the background sync daemon.', category: 'daemon' },
    { name: 'mcp', syntax: 'conductor mcp', description: 'Run the MCP server over stdio.', category: 'mcp' },
    { name: 'doctor', syntax: 'conductor doctor', description: 'Check the local setup and report anything that needs fixing.', category: 'debug' },
    { name: 'config', syntax: 'conductor config set <key> <value>', description: 'Read or change CLI configuration.', category: 'config' },
  ],
  claudeIntegration: {
    description: 'Conductor installs slash commands, agents and skills into .claude/ so Claude Code can work your plans.',
    mcpConfig: '{\n  "mcpServers": {\n    "conductor": { "command": "conductor", "args": ["mcp"] }\n  }\n}',
    slashCommands: [{ name: '/conductor:prd', description: 'Write a PRD from an idea' }, { name: '/conductor:implement', description: 'Implement a Work Item end to end' }],
    agents: [{ name: 'conductor-coder', description: 'Implements one task from a breakdown' }],
    skills: [{ name: 'conductor-marketing-create', description: 'Create marketing content' }],
  },
  mcpTools: [
    { name: 'create_work_item', description: 'Create a Work Item in a workflow.', category: 'issues', requiredParams: ['title', 'workflow'] },
    { name: 'list_documents', description: 'List the documents attached to a Work Item.', category: 'documents', requiredParams: ['workItemId'] },
    { name: 'add_comment', description: 'Comment on a Work Item or document.', category: 'comments' },
    { name: 'list_workflows', description: 'List the workspace workflows.', category: 'workflows' },
  ],
}
/** An Issue whose description is markdown, for the description-card visual spec. */
export const MARKDOWN_DESCRIPTION_ITEM = {
  ...ISSUES[1], id: 'wi-6', displayId: 'COND-6', sequenceNumber: 6, title: 'Markdown description sample',
  description: '## Why\n\nThe export must be **fast** and safe.\n\n- Stream the rows\n- Skip empty columns\n\nSee the [design notes](https://example.com/notes).',
}

export const CLI_MANIFEST_URL = 'https://unpkg.com/@cliangdev/conductor@latest/assets/cli-manifest.json'

const SEEDED: Rule[] = [
  [/^\/api\/v1\/projects$/, [PROJECT]],
  [new RegExp(`^/api/v1/projects/${PID}$`), PROJECT],
  [/\/members$/, [
    { userId: 'user-1', name: 'Pat Example', email: 'pat@example.com', avatarUrl: null, joinedAt: NOW, roles: ['ADMIN'] },
    { userId: 'user-2', name: 'Sam Reviewer', email: 'sam@example.com', avatarUrl: null, joinedAt: NOW, roles: ['REVIEWER'] },
  ]],
  [/\/workflows\/by-slug\/ENGINEERING$/, WORKFLOW_VIEW],
  [/\/workflows\/by-slug\/MARKETING$/, MARKETING_VIEW],
  [/\/marketing\/insights$/, INSIGHTS],
  [/\/workflows$/, [WORKFLOW_DTO, MARKETING_DTO]],
  [/\/workflows\/wf-1$/, { ...WORKFLOW_DTO, id: 'wf-1', name: 'Nightly build', slug: undefined, kind: 'AUTOMATION', yaml: 'name: nightly\non: manual\n', definition: null }],
  [/\/workflows\/wf-1\/runs$/, RUNS],
  [/\/workflows\/wf-1\/runs\/run-1$/, RUN_DETAIL],
  [/\/work-items$/, ISSUES],
  [/\/work-items\/by-display\/COND-6$/, MARKDOWN_DESCRIPTION_ITEM],
  [/\/work-items\/wi-6$/, MARKDOWN_DESCRIPTION_ITEM],
  [/\/work-items\/by-display\/COND-5$/, REVIEW_ITEM],
  [/\/work-items\/wi-5$/, REVIEW_ITEM],
  [/\/work-items\/wi-5\/documents$/, [{ id: REVIEW_DOC_ID, filename: 'spec.md', contentType: 'text/markdown' }]],
  [/\/work-items\/wi-5\/documents\/doc-review$/, { id: REVIEW_DOC_ID, filename: 'spec.md', contentType: 'text/markdown', content: `# Checkout\n\n${REVIEW_DOC_TEXT}\n`, contentHash: 'h5' }],
  [/\/work-items\/wi-5\/reviewers$/, [{ userId: 'user-1', name: 'Pat Example', email: 'pat@example.com' }]],
  [/\/work-items\/by-display\/COND-10$/, EMPTY_DOCS_ITEM],
  [/\/work-items\/wi-10$/, EMPTY_DOCS_ITEM],
  [/\/work-items\/wi-10\/documents$/, []],
  [/\/work-items\/wi-10\/dependencies$/, { blockedBy: [], blocks: [], relatesTo: [] }],
  [/\/work-items\/by-display\/COND-11$/, TAB_MENU_ITEM],
  [/\/work-items\/wi-11$/, TAB_MENU_ITEM],
  [/\/work-items\/wi-11\/documents$/, TAB_MENU_DOCS],
  [/\/work-items\/wi-11\/documents\/(doc-tm-\d+)$/, (m: RegExpMatchArray) => ({
    ...TAB_MENU_DOCS.find((d) => d.id === m[1]), content: m[1] === 'doc-tm-4' ? '<h1>Wireframes</h1>' : '# Notes\n\nSome text.\n', contentHash: `h-${m[1]}`,
  })],
  [/\/work-items\/wi-11\/dependencies$/, { blockedBy: [], blocks: [], relatesTo: [] }],
  [/\/work-items\/by-display\/COND-8$/, PARENT_PICKER_ITEM],
  [/\/work-items\/wi-8$/, PARENT_PICKER_ITEM],
  [/\/work-items\/by-display\/COND-7$/, STALE_ITEM],
  [/\/work-items\/wi-7$/, STALE_ITEM],
  [/\/work-items\/wi-7\/documents$/, [{ id: 'doc-stale', filename: 'prd.html', contentType: 'text/html' }]],
  [/\/work-items\/wi-7\/documents\/doc-stale$/, { id: 'doc-stale', filename: 'prd.html', contentType: 'text/html', content: '<h1>Checkout</h1><p>Three taps.</p>', contentHash: 'h7' }],
  [/\/work-items\/wi-7\/reviewers$/, [{ userId: 'user-2', name: 'Sam Reviewer', email: 'sam@example.com' }]],
  [/\/work-items\/wi-7\/reviews$/, [STALE_REVIEW]],
  [/\/work-items\/by-display\/POST-9$/, POST_ITEM],
  [/\/work-items\/post-9$/, POST_ITEM],
  [/\/work-items\/post-9\/reviewers$/, [{ userId: 'user-1', name: 'Pat Example', email: 'pat@example.com' }]],
  [/\/work-items\/post-9\/publish-preflight$/, POST_PREFLIGHT],
  [/\/work-items\/post-9\/publish-targets$/, [POST_TARGET]],
  [/\/projects\/proj-1\/publish-targets$/, [POST_TARGET_OPTION]],
  [/\/work-items\/by-display\/COND-1$/, { ...ISSUES[0], description: 'Make Conductor usable on a phone.' }],
  [/\/work-items\/wi-1$/, { ...ISSUES[0], description: 'Make Conductor usable on a phone.' }],
  [/\/work-items\/wi-1\/documents$/, [{ id: 'doc-prd', filename: 'prd.md', contentType: 'text/markdown' }]],
  [/\/work-items\/wi-1\/documents\/doc-prd$/, { id: 'doc-prd', filename: 'prd.md', contentType: 'text/markdown', content: PRD_MARKDOWN, contentHash: 'h1' }],
  [/\/work-items\/wi-1\/documents\/prd\.md\/versions$/, { versions: PRD_VERSIONS, nextCursor: null }],
  [/\/work-items\/wi-1\/documents\/prd\.md\/versions\/(\d+)$/, (m: RegExpMatchArray) => ({
    version: PRD_VERSIONS.find((v) => v.number === Number(m[1])), content: prdVersionText(Number(m[1])),
  })],
  [/\/work-items\/wi-1\/reviewers$/, [{ userId: 'user-2', name: 'Sam Reviewer', email: 'sam@example.com' }]],
  [/\/work-items\/wi-1\/comments$/, [
    { id: 'c-1', body: 'Can we cap the tab bar at four items?', authorId: 'user-2', authorName: 'Sam Reviewer', createdAt: NOW, replies: [], resolved: false },
  ]],
  [/\/workflows\/wf-1\/versions$/, { activeVersion: 2, totalWorkItems: 4, versions: [
    { version: 2, schemaVersion: 1, publishedAt: NOW, publishedBy: 'Pat Example', active: true, workItemCount: 3, changeSummary: { statusesAdded: ['IN_REVIEW'], statusesRemoved: [] } },
    { version: 1, schemaVersion: 1, publishedAt: '2026-11-01T10:00:00.000Z', publishedBy: 'Sam Reviewer', active: false, workItemCount: 1, changeSummary: { statusesAdded: [], statusesRemoved: [] } },
  ] }],
  [/\/delivery-overview$/, DELIVERY_OVERVIEW],
  [/\/work-items\/issue-1$/, { ...ISSUES[0], id: 'issue-1' }],
  [/\/agents$/, AGENTS],
  [/\/agents\/providers$/, [{ id: 'anthropic', defaultModel: 'claude-sonnet-5-5', defaultModelIsLive: false }, { id: 'openai', defaultModel: null, defaultModelIsLive: true }]],
  [/\/agents\/providers\/[^/]+\/models$/, { models: [{ id: 'claude-sonnet-5-5', latest: true }, { id: 'claude-haiku-5', latest: false }] }],
  [/\/agents\/agent-1$/, AGENT],
  [/\/trash$/, { retentionDays: 30, items: [
    { kind: 'project_doc', id: 'doc-trashed-1', name: 'Onboarding checklist for new reviewers (restored draft)', location: 'Docs/Guides/Reviewer onboarding', link: null, deletedBy: { id: 'user-2', name: 'Sam Reviewer' }, deletedAt: NOW, daysLeft: 30 },
    { kind: 'work_item_document', id: 'wid-trashed-1', name: 'test-plan.md', location: 'COND-12 / test-plan.md', link: '/app/projects/' + PID + '/engineering/issues/COND-12', deletedBy: { id: null, name: 'Release agent (key)' }, deletedAt: NOW, daysLeft: 12 },
    { kind: 'wiki_page', id: 'wiki-trashed-1', name: 'pricing-experiments-2026.md', location: 'marketing/experiments/pricing-experiments-2026.md', link: '/app/projects/' + PID + '/knowledge', deletedBy: { id: 'user-1', name: 'Pat Example' }, deletedAt: NOW, daysLeft: 1 },
  ] }],
  [/\/memories\/counts$/, { liveTotal: 7, raw: 4, consolidated: 3, superseded: 1 }],
  [/\/memories$/, { items: MEMORIES, total: MEMORIES.length }],
  [/\/marketing\/overview$/, MARKETING_OVERVIEW],
  [/\/marketing\/verification$/, MARKETING_VERIFICATION],
  [/\/invites$/, [{ id: 'inv-1', email: 'new@example.com', role: 'CREATOR', status: 'PENDING', createdAt: NOW }]],
]

const RULES: Rule[] = SEEDED

export interface RecordedRequest {
  method: string
  path: string
  body: unknown
}

export function respondFor(method: string, pathname: string, search = ''): unknown {
  if (/\/work-items$/.test(pathname) && search.includes('workflow=MARKETING')) return []
  if (/\/work-items$/.test(pathname) && search.includes('q=zzz')) return []
  for (const [re, body] of RULES) {
    const m = pathname.match(re)
    if (m) return typeof body === 'function' ? body(m) : body
  }
  return method === 'GET' ? [] : {}
}

async function fulfillJson(route: Route, body: unknown) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' },
    body: JSON.stringify(body),
  })
}

// @monaco-editor/react loads Monaco from the jsdelivr CDN, and the mocked browser has no network: serve the
// installed copy (the same files) instead, whatever version the loader asks for.
const MONACO_CDN_PATH = /^\/npm\/monaco-editor@[^/]+\/min\/(vs\/.+)$/
const MONACO_TYPES: Record<string, string> = { js: 'text/javascript', css: 'text/css', ttf: 'font/ttf', json: 'application/json' }

function monacoFromDisk(url: URL) {
  if (url.hostname !== 'cdn.jsdelivr.net') return null
  const match = url.pathname.match(MONACO_CDN_PATH)
  if (!match) return null
  const file = path.join(process.cwd(), 'node_modules', 'monaco-editor', 'min', match[1])
  const root = path.join(process.cwd(), 'node_modules', 'monaco-editor') + path.sep
  if (!file.startsWith(root) || !existsSync(file)) return null
  const type = MONACO_TYPES[file.split('.').pop() ?? ''] ?? 'application/octet-stream'
  return { status: 200, contentType: type, headers: { 'access-control-allow-origin': '*' }, body: readFileSync(file) }
}

/** Signs the browser in (localStorage + cookie, which is all AuthContext and the middleware read) and answers the API. */
export async function installMockApp(context: BrowserContext, baseURL: string, opts: { log?: string[]; requests?: RecordedRequest[] } = {}) {
  const host = new URL(baseURL).hostname
  await context.clock.install({ time: new Date('2026-12-08T10:00:00.000Z') })
  await context.addCookies([{ name: 'access_token', value: 'mock-token', url: baseURL }])
  await context.addInitScript(
    ({ user, projectId }) => {
      localStorage.setItem('access_token', 'mock-token')
      localStorage.setItem('user', JSON.stringify(user))
      localStorage.setItem('active_project_id', projectId)
    },
    { user: USER, projectId: PID },
  )
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin === MOCK_API_ORIGIN) {
      if (route.request().method() === 'OPTIONS') return fulfillJson(route, {})
      const req = route.request()
      if (req.method() !== 'GET') {
        let body: unknown = null
        try { body = req.postDataJSON() } catch { body = req.postData() }
        opts.requests?.push({ method: req.method(), path: url.pathname, body })
      }
      opts.log?.push(`${route.request().method()} ${url.pathname}`)
      return fulfillJson(route, respondFor(route.request().method(), url.pathname, url.search))
    }
    if (url.href === CLI_MANIFEST_URL) return fulfillJson(route, CLI_MANIFEST)
    const monaco = monacoFromDisk(url)
    if (monaco) return route.fulfill(monaco)
    if (url.hostname === host || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue()
    return route.abort()
  })
}

const ERROR_BOUNDARY = /couldn.t load|Something went wrong|Application error/i

/** Collects uncaught page errors so a crash cannot hide behind a passing layout check. */
export function trackPageErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  return errors
}

/** Throws (with the page error message) when the app rendered its error boundary or threw. */
/**
 * React's recoverable hydration errors (#418 server/client HTML mismatch, #423 recovered by client render,
 * #425 text mismatch): React re-renders on the client and the page works, so they are reported, not
 * treated as a crash. They showed up intermittently on Linux CI only (2026-12-09, Issues list after the
 * project-home redirect) and are tracked as a follow-up.
 */
export const RECOVERABLE_HYDRATION = /Minified React error #(418|423|425)\b/

export async function assertNoCrash(
  page: Page,
  pageErrors: string[],
  route: string,
  allowedErrors: RegExp[] = [],
  onRecoverable?: (messages: string[]) => void,
) {
  const recoverable = pageErrors.filter((m) => RECOVERABLE_HYDRATION.test(m))
  if (recoverable.length) onRecoverable?.(recoverable)
  pageErrors = pageErrors.filter((m) => !RECOVERABLE_HYDRATION.test(m) && !allowedErrors.some((re) => re.test(m)))
  const boundary = await page.getByText(ERROR_BOUNDARY).filter({ visible: true }).count()
  if (boundary > 0 || pageErrors.length > 0) {
    throw new Error(`${route} crashed: ${boundary > 0 ? 'error boundary visible; ' : ''}${pageErrors.join(' | ') || 'no pageerror captured'}`)
  }
}

export async function openRoute(page: Page, url: string, opts: { dark?: boolean } = {}) {
  await page.addInitScript((dark) => localStorage.setItem('theme', dark ? 'dark' : 'light'), !!opts.dark)
  await page.goto(url)
  await page.waitForLoadState('networkidle')
}
