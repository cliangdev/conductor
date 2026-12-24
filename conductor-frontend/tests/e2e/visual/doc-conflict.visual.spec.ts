import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { openPrompt } from '../doc-conflict'

// The three prompts the Work Item editor raises: the save conflict, the deleted document, unsaved changes.
// Baselines are Linux-only; generate them with scripts/pw-docker.sh --project=visual --update-snapshots.

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-1'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  for (const kind of ['conflict', 'deleted', 'unsaved'] as const) {
    test(`doc editor ${kind} prompt ${mode}`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await installMockApp(context, baseURL!)
      await openRoute(page, URL, { dark })
      await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
      await openPrompt(page, kind)
      await expect(page).toHaveScreenshot(`doc-${kind}-prompt-${mode}.png`, SHOT)
    })
  }
}
