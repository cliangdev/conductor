import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// TP-137: the rename dialog showing the commands warning. The COND-11 fixture's first tab is prd.md, a name the
// commands look for, as prd.html is. Baselines are Linux-only; generate with the pw-docker wrapper and --update-snapshots=all.

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-11'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  test(`rename dialog commands warning ${mode}`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark })
    await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
    await expect(page.locator('.animate-pulse')).toHaveCount(0)
    await expect(page.getByText(/Created by/)).toBeVisible()
    await page.getByRole('button', { name: 'Actions for prd.md' }).click()
    await page.getByRole('menuitem', { name: /Rename/ }).click()
    await expect(page.getByTestId('command-name-warning')).toBeVisible()
    await expect(page).toHaveScreenshot(`rename-warning-${mode}.png`, SHOT)
  })
}
