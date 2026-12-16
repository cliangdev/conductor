import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// A markdown description rendered in the Work Item description card. Baselines are Linux-only; generate
// them with scripts/pw-docker.sh --project=visual --update-snapshots (see pages.visual.spec.ts).

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  test(`description markdown ${mode}`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await installMockApp(context, baseURL!)
    await openRoute(page, '/app/projects/proj-1/engineering/issues/COND-6', { dark })
    await expect(page.getByRole('link', { name: 'design notes' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Why' })).toBeVisible()
    await expect(page).toHaveScreenshot(`description-markdown-${mode}.png`, SHOT)
  })
}
