import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// TP-147: the description open in the markdown editor (COND-6, unfrozen) and the frozen-reason state (COND-5,
// in review). Baselines are Linux-only; generate them with the Docker wrapper and --update-snapshots
// (see pages.visual.spec.ts).

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const BASE = '/app/projects/proj-1/engineering/issues'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'

  test(`description editor open ${mode}`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await installMockApp(context, baseURL!)
    await openRoute(page, `${BASE}/COND-6`, { dark })
    await page.getByRole('heading', { name: 'Description', level: 2 }).locator('..').getByRole('button', { name: 'Edit', exact: true }).click()
    const editor = page.getByRole('region', { name: 'Editing description' })
    await expect(editor).toBeVisible()
    await expect(editor.getByRole('button', { name: 'Save' })).toBeVisible()
    await editor.scrollIntoViewIfNeeded()
    await page.evaluate(() => document.querySelectorAll('main, div').forEach((e) => { if (e.scrollHeight > e.clientHeight + 50) e.scrollTop = e.scrollHeight }))
    await expect(page).toHaveScreenshot(`description-edit-${mode}.png`, SHOT)
  })

  test(`description frozen reason ${mode}`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await installMockApp(context, baseURL!)
    await openRoute(page, `${BASE}/COND-5`, { dark })
    const reason = page.getByText(/locked while this .* is In review/i)
    await reason.scrollIntoViewIfNeeded()
    await expect(reason).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Description', level: 2 }).locator('..').getByRole('button')).toHaveCount(0)
    await expect(page).toHaveScreenshot(`description-frozen-${mode}.png`, SHOT)
  })
}
