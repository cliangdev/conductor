import type { Page } from '@playwright/test'

/**
 * Every page under src/app/app, as an App Router route pattern. The mobile overflow check visits each
 * one; routes.manifest.test.ts fails (naming the route) when a page.tsx has no entry here.
 *
 * Dynamic segments resolve through FIXTURE_IDS. A route that cannot render against the mocked API
 * carries `skip` with the reason.
 */
export const FIXTURE_IDS: Record<string, string> = {
  projectId: 'proj-1',
  area: 'engineering',
  noun: 'issues',
  displayId: 'COND-1',
  issueId: 'issue-1',
  agentId: 'agent-1',
  docId: 'doc-1',
  connectorId: 'github',
  creativeId: 'creative-1',
  channel: 'tiktok',
  workflowId: 'wf-1',
  runId: 'run-1',
}

export interface RouteEntry {
  route: string
  skip?: string
  /** A page error the route throws on `main` today (an app bug, not a fixture gap): the crash guard tolerates a match, and only that. */
  knownPageError?: { pattern: RegExp; reason: string }
}

const P = '/app/projects/[projectId]'

export const ROUTE_MANIFEST: RouteEntry[] = [
  { route: '/app/projects' },
  { route: '/app/projects/new' },
  { route: P },
  { route: `${P}/[area]/[noun]` },
  { route: `${P}/[area]/[noun]/[displayId]` },
  { route: `${P}/[area]/[noun]/new` },
  { route: `${P}/issues/[issueId]` },
  { route: `${P}/roadmap` },
  { route: `${P}/memory` },
  { route: `${P}/agents` },
  {
    route: `${P}/agents/new`,
    knownPageError: { pattern: /Minified React error #418/, reason: 'AgentForm seeds a random avatar in useState, so server and client render different emoji (hydration mismatch)' },
  },
  { route: `${P}/agents/[agentId]` },
  { route: `${P}/agents/[agentId]/overview` },
  { route: `${P}/agents/[agentId]/settings` },
  { route: `${P}/docs` },
  { route: `${P}/docs/[docId]` },
  { route: `${P}/docs/[docId]/edit` },
  { route: `${P}/integrations` },
  { route: `${P}/integrations/[connectorId]` },
  { route: `${P}/knowledge` },
  { route: `${P}/knowledge/activity` },
  { route: `${P}/knowledge/ask` },
  { route: `${P}/knowledge/manage` },
  { route: `${P}/knowledge/memory` },
  { route: `${P}/knowledge/page` },
  { route: `${P}/knowledge/sources` },
  { route: `${P}/marketing/consent` },
  { route: `${P}/marketing/creatives` },
  { route: `${P}/marketing/creatives/[creativeId]` },
  { route: `${P}/marketing/definitions` },
  { route: `${P}/marketing/insights` },
  { route: `${P}/marketing/media` },
  { route: `${P}/marketing/overview` },
  { route: `${P}/marketing/overview/[channel]` },
  { route: `${P}/marketing/verification` },
  { route: `${P}/settings` },
  { route: `${P}/settings/api-keys` },
  { route: `${P}/settings/brand` },
  { route: `${P}/settings/cli` },
  { route: `${P}/settings/general` },
  { route: `${P}/settings/members` },
  { route: `${P}/settings/milestones` },
  { route: `${P}/settings/notifications` },
  { route: `${P}/settings/providers` },
  { route: `${P}/settings/secrets` },
  { route: `${P}/trash` },
  { route: `${P}/workflows` },
  { route: `${P}/workflows/new`, knownPageError: { pattern: /^Event$/, reason: 'the YAML editor loads Monaco from a CDN, which the harness blocks (the script load fails with a bare Event)' }, },
  { route: `${P}/workflows/[workflowId]` },
  { route: `${P}/workflows/[workflowId]/definition`, knownPageError: { pattern: /^Event$/, reason: 'the YAML editor loads Monaco from a CDN, which the harness blocks (the script load fails with a bare Event)' }, },
  { route: `${P}/workflows/[workflowId]/runs` },
  { route: `${P}/workflows/[workflowId]/runs/[runId]` },
  { route: `${P}/workflows/lifecycle/new` },
  { route: `${P}/workflows/lifecycle/[workflowId]` },
  { route: `${P}/workflows/lifecycle/[workflowId]/editor` },
  { route: `${P}/workflows/lifecycle/[workflowId]/overview` },
  { route: `${P}/workflows/lifecycle/[workflowId]/versions` },
]

/**
 * The same pages opened in another state, so the overflow check also sees them there. A variant's `route` must be in
 * ROUTE_MANIFEST (that is what the completeness test keys on); `search` is appended after the route resolves.
 */
/** Opens the Markdown editor on the document the Work Item page shows (kept free of the Playwright runtime: vitest loads this file). */
async function openEditor(page: Page) {
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByRole('region', { name: 'Editing prd.md' }).waitFor()
}

export const ROUTE_VARIANTS: { route: string; search: string; name: string; open?: (page: Page) => Promise<void>; minWidth?: number }[] = [
  { route: `${P}/[area]/[noun]/[displayId]`, search: '?doc=prd.md&version=6', name: 'Work Item document in history mode' },
  { route: `${P}/[area]/[noun]/[displayId]`, search: '', name: 'Work Item document editor open', open: openEditor, minWidth: 768 },
]

export function resolveRoute(route: string): string {
  return route.replace(/\[(\w+)\]/g, (_, name: string) => {
    const id = FIXTURE_IDS[name]
    if (!id) throw new Error(`No fixture id for dynamic segment [${name}] in ${route}`)
    return id
  })
}

/** Route patterns for every page.tsx under `appDir` (e.g. src/app/app), as /app/... patterns. */
export function pageRoutesOnDisk(appDir: string, fs: typeof import('node:fs'), path: typeof import('node:path')): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else if (e.name === 'page.tsx') {
        const rel = path.relative(appDir, dir).split(path.sep).join('/')
        out.push(rel ? `/app/${rel}` : '/app')
      }
    }
  }
  walk(appDir)
  return out.sort()
}
