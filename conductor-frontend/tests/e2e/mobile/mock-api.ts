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

/** A Work Item awaiting review where the signed-in user is the assigned reviewer. */
export const REVIEW_ITEM = {
  ...ISSUES[0], id: 'wi-5', displayId: 'COND-5', sequenceNumber: 5, title: 'Review me: phone checkout copy',
  type: 'ISSUE', status: 'IN_REVIEW', unresolvedCommentCount: 0, assignee: null, createdBy: 'user-2',
  description: 'Copy for the phone checkout.', reviewers: [{ userId: 'user-1', name: 'Pat Example' }],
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

const RUNS = [
  ['run-1', 'SUCCESS', 'MANUAL'], ['run-2', 'FAILED', 'SCHEDULE'], ['run-3', 'SUCCESS', 'WEBHOOK'], ['run-4', 'RUNNING', 'MANUAL'],
].map(([id, status, triggerType], i) => ({
  id, workflowId: 'wf-1', triggerType, status, startedAt: `2026-12-0${i + 1}T09:00:00.000Z`,
  completedAt: status === 'RUNNING' ? undefined : `2026-12-0${i + 1}T09:04:00.000Z`,
}))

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
  [/\/work-items$/, ISSUES],
  [/\/work-items\/by-display\/COND-5$/, REVIEW_ITEM],
  [/\/work-items\/wi-5$/, REVIEW_ITEM],
  [/\/work-items\/wi-5\/documents$/, [{ id: REVIEW_DOC_ID, filename: 'spec.md', contentType: 'text/markdown' }]],
  [/\/work-items\/wi-5\/documents\/doc-review$/, { id: REVIEW_DOC_ID, filename: 'spec.md', contentType: 'text/markdown', content: `# Checkout\n\n${REVIEW_DOC_TEXT}\n`, contentHash: 'h5' }],
  [/\/work-items\/wi-5\/reviewers$/, [{ userId: 'user-1', name: 'Pat Example', email: 'pat@example.com' }]],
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
  [/\/work-items\/wi-1\/reviewers$/, [{ userId: 'user-2', name: 'Sam Reviewer', email: 'sam@example.com' }]],
  [/\/work-items\/wi-1\/comments$/, [
    { id: 'c-1', body: 'Can we cap the tab bar at four items?', authorId: 'user-2', authorName: 'Sam Reviewer', createdAt: NOW, replies: [], resolved: false },
  ]],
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
    if (url.hostname === host || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue()
    return route.abort()
  })
}

export async function openRoute(page: Page, url: string, opts: { dark?: boolean } = {}) {
  await page.addInitScript((dark) => localStorage.setItem('theme', dark ? 'dark' : 'light'), !!opts.dark)
  await page.goto(url)
  await page.waitForLoadState('networkidle')
}
