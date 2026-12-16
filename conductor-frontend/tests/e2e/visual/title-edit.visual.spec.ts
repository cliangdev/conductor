import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// COND-178 (TP-142): the title being edited in place, and the "A title is required" error, light and dark.
//   scripts/pw-docker.sh --project=visual tests/e2e/visual/title-edit.visual.spec.ts

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-8'

test.use({ viewport: { width: 1280, height: 800 } })

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'

  test(`title being edited ${mode}`, async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark })
    await page.getByRole('button', { name: 'Wire the checkout button' }).click()
    await expect(page.getByRole('textbox', { name: 'Title' })).toBeFocused()
    await expect(page.getByRole('heading', { level: 1 }).locator('xpath=../..')).toHaveScreenshot(`title-edit-${mode}.png`, SHOT)
  })

  test(`title required error ${mode}`, async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark })
    await page.getByRole('button', { name: 'Wire the checkout button' }).click()
    await page.getByRole('textbox', { name: 'Title' }).fill('   ')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('alert').filter({ hasText: 'A title is required' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 }).locator('xpath=../..')).toHaveScreenshot(`title-edit-required-${mode}.png`, SHOT)
  })
}
