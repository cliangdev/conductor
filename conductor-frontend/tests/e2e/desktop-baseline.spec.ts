import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from './mobile/mock-api'

// 1280px desktop baselines taken BEFORE any responsive-primitive change, so a later change that moves a
// desktop pixel shows up here. Each page is chosen for the shared primitives it exercises. The API is
// mocked in the browser (see mobile/mock-api.ts) and the clock is pinned, so the run needs no backend.
//
// Snapshots are per platform (see snapshotPathTemplate in playwright.config.ts) and committed for macOS.
// CI does not run this project (Linux rasterises text differently); run it locally:
//   PW_BASE_URL=... npx playwright test --project=desktop-baseline [--update-snapshots]

const P = '/app/projects/proj-1'
const PAGES = [
  { name: 'issues-list', url: `${P}/engineering/issues`, ready: 'COND-3' }, // PageHeader, ListToolbar, FilterPills, grid
  { name: 'work-item-detail', url: `${P}/engineering/issues/COND-1`, ready: 'Goals' }, // Tabs, ResizableSplit, ReviewBar, CommentableDocument
  { name: 'workflow-runs', url: `${P}/workflows/wf-1/runs`, ready: 'run-4' }, // table
  { name: 'settings-members-invite', url: `${P}/settings/members`, ready: 'Sam Reviewer' }, // Modal via invite
  { name: 'marketing-insights', url: `${P}/marketing/insights`, ready: 'By platform' }, // tables, charts
]

test.use({ viewport: { width: 1280, height: 800 } })

for (const { name, url, ready } of PAGES) {
  test(`desktop baseline: ${name}`, async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await openRoute(page, url)
    await expect(page.locator('main').getByText(ready).filter({ visible: true }).first()).toBeVisible()
    if (name === 'settings-members-invite') {
      await page.getByRole('button', { name: /invite member/i }).first().click()
      await expect(page.getByRole('dialog')).toBeVisible()
    }
    await expect(page).toHaveScreenshot(`${name}.png`, { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 })
  })
}
