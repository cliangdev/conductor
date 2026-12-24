import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'

// COND-175 (TP-145): the parent picker is a labelled combobox; arrows move through results, Enter picks,
// Escape closes, the result count is announced; no axe violations while it is open (light and dark).

test.use({ viewport: { width: 1280, height: 800 } })

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  test(`a11y: parent picker (${mode})`, async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await openRoute(page, '/app/projects/proj-1/engineering/issues/COND-8', { dark })

    const box = page.getByRole('combobox', { name: 'Set parent' })
    await box.click()
    await expect(box).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('listbox', { name: 'Matching Work Items' })).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'matching Work Item' })).toHaveText(/\d+ matching Work Items?/)

    await page.keyboard.press('ArrowDown')
    const second = page.getByRole('listbox', { name: 'Matching Work Items' }).getByRole('option').nth(1)
    await expect(second).toHaveAttribute('aria-selected', 'true')
    await expect(box).toHaveAttribute('aria-activedescendant', (await second.getAttribute('id'))!)

    await expectNoA11yViolations(page, { include: '[data-testid="parent-picker"]', route: `parent-picker-${mode}` })

    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox')).toBeHidden()
  })
}

test('a11y: Enter on the active result saves the parent', async ({ page, context, baseURL }) => {
  const requests: { method: string; path: string; body: unknown }[] = []
  await installMockApp(context, baseURL!, { requests })
  await openRoute(page, '/app/projects/proj-1/engineering/issues/COND-8')
  await page.getByRole('combobox', { name: 'Set parent' }).click()
  await expect(page.getByRole('listbox', { name: 'Matching Work Items' }).getByRole('option').first()).toBeVisible()
  await page.keyboard.press('Enter')
  await expect.poll(() => requests.find((r) => r.method === 'PATCH')?.body).toMatchObject({ parentWorkItemId: 'wi-1' })
})
