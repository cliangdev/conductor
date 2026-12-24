import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// TP-138: the delete confirmation, open: destructive button style, names the document.
// Baselines are Linux-only; generate them with scripts/pw-docker.sh --project=visual --update-snapshots=all.

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-11'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  test(`delete confirmation ${mode}`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark })
    await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
    await expect(page.locator('.animate-pulse')).toHaveCount(0)
    await expect(page.getByText(/Created by/)).toBeVisible()
    await page.getByRole('button', { name: 'Actions for notes.md' }).click()
    await page.getByRole('menuitem', { name: /Delete/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: 'Delete notes.md?' })).toBeVisible()
    // The dialog is compared as its own element: a whole page's 0.2% tolerance would hide a missing name or sentence.
    await expect(dialog).toHaveScreenshot(`doc-delete-${mode}.png`, { ...SHOT, maxDiffPixelRatio: 0 })
  })
}
