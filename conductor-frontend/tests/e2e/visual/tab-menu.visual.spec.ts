import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// TP-134 / TP-162: the per-tab menu open, and the rename dialog with the "That name is taken" error.
// Baselines are Linux-only; generate them with scripts/pw-docker.sh --project=visual --update-snapshots=all.

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-11'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  for (const state of ['menu', 'taken'] as const) {
    test(`tab menu ${state} ${mode}`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await installMockApp(context, baseURL!)
      await openRoute(page, URL, { dark })
      await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
      await expect(page.locator('.animate-pulse')).toHaveCount(0)
      await expect(page.getByText(/Created by/)).toBeVisible()
      await page.getByRole('button', { name: 'Actions for prd.md' }).click()
      await expect(page.getByRole('menuitem', { name: /Rename/ })).toBeVisible()
      if (state === 'taken') {
        await page.getByRole('menuitem', { name: /Rename/ }).click()
        const input = page.getByLabel('Filename')
        await input.fill('notes.md')
        await page.getByRole('button', { name: 'Rename', exact: true }).click()
        await expect(page.getByRole('dialog').getByRole('alert').filter({ hasText: 'That name is taken' })).toHaveText('That name is taken')
      }
      // The open menu is compared as its own element: a whole page's 0.2% tolerance would hide a missing or added item.
      if (state === 'menu') {
        await expect(page.getByRole('menu')).toHaveScreenshot(`tab-menu-${state}-${mode}.png`, { ...SHOT, maxDiffPixelRatio: 0 })
        return
      }
      await expect(page).toHaveScreenshot(`tab-menu-${state}-${mode}.png`, SHOT)
    })
  }
}
