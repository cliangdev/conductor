import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// COND-175 (TP-144): the parent picker open with results, with no results, and showing the loop error, light and dark.
//   scripts/pw-docker.sh --project=visual tests/e2e/visual/parent-picker.visual.spec.ts

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-8'

test.use({ viewport: { width: 1280, height: 800 } })

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'

  test(`parent picker with results ${mode}`, async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark })
    await page.getByRole('combobox', { name: 'Set parent' }).click()
    await expect(page.getByRole('listbox', { name: 'Matching Work Items' }).getByRole('option').first()).toBeVisible()
    await expect(page.getByTestId('properties-panel')).toHaveScreenshot(`parent-picker-results-${mode}.png`, SHOT)
  })

  test(`parent picker with no results ${mode}`, async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark })
    await page.getByRole('combobox', { name: 'Set parent' }).fill('zzz')
    await expect(page.getByText('No matching Work Items')).toBeVisible()
    await expect(page.getByTestId('properties-panel')).toHaveScreenshot(`parent-picker-empty-${mode}.png`, SHOT)
  })

  test(`parent picker loop error ${mode}`, async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await page.route(/\/api\/v2\/projects\/proj-1\/work-items\/wi-8$/, (route) =>
      route.request().method() === 'PATCH'
        ? route.fulfill({
            status: 409,
            contentType: 'application/problem+json',
            headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' },
            body: JSON.stringify({ title: 'Conflict', status: 409, detail: 'Cannot make that item the parent: it sits beneath this one, which would create a cycle' }),
          })
        : route.fallback(),
    )
    await openRoute(page, URL, { dark })
    await page.getByRole('combobox', { name: 'Set parent' }).click()
    await page.getByRole('listbox', { name: 'Matching Work Items' }).getByRole('option').first().click()
    await expect(page.getByRole('alert').filter({ hasText: 'A Work Item cannot be placed under its own child' })).toBeVisible()
    await expect(page.getByTestId('properties-panel')).toHaveScreenshot(`parent-picker-loop-error-${mode}.png`, SHOT)
  })
}
