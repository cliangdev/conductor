import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'

// TP-139: the delete confirmation is clean, Escape cancels, focus starts on Cancel, and after a delete focus lands on the next tab.
test.use({ viewport: { width: 1280, height: 800 } })

const URL = '/app/projects/proj-1/engineering/issues/COND-11'

test.beforeEach(async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await openRoute(page, URL)
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
  await page.getByRole('button', { name: 'Actions for notes.md' }).click()
  await page.getByRole('menuitem', { name: /Delete/ }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('no axe violations with the delete confirmation open', async ({ page }) => {
  await expectNoA11yViolations(page, { include: '[role="dialog"]' })
})

test('focus starts on Cancel, not Delete', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).not.toBeFocused()
})

test('Escape cancels and nothing is deleted', async ({ page }) => {
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByRole('tab', { name: /notes\.md/ })).toBeVisible()
})

test('after a delete, focus lands on a tab', async ({ page }) => {
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByRole('tab').and(page.locator(':focus'))).toHaveCount(1)
})
