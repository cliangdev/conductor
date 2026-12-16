import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// COND-187: the New Work Item dialog with the optional First document field, empty and filled.
// Baselines are Linux-only; generate them with scripts/pw-docker.sh --project=visual --update-snapshots.

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const LIST = '/app/projects/proj-1/engineering/issues'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  for (const state of ['empty', 'filled'] as const) {
    test(`new work item dialog first document ${state} ${mode}`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await installMockApp(context, baseURL!)
      await openRoute(page, LIST, { dark })
      await page.getByRole('button', { name: /^New / }).click()
      const field = page.getByLabel(/^First document/)
      await expect(field).toBeVisible()
      if (state === 'filled') {
        await page.getByLabel(/^Title/).fill('Checkout redesign')
        await field.fill('prd.md')
      }
      await expect(page).toHaveScreenshot(`create-first-doc-${state}-${mode}.png`, SHOT)
    })
  }
}
