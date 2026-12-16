import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'

test.use({ viewport: { width: 1280, height: 800 } })

const URL = '/app/projects/proj-1/engineering/issues/COND-1'

test.beforeEach(async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await openRoute(page, URL)
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
  await page.getByRole('button', { name: 'New document' }).click()
  await expect(page.getByLabel('Filename')).toBeVisible()
})

test('no axe violations with the dialog open', async ({ page }) => {
  await expectNoA11yViolations(page, { include: '[role="dialog"]' })
})

test('the name field is labelled and its error is tied to it; Enter submits', async ({ page }) => {
  const input = page.getByLabel('Filename')
  await expect(input).toBeFocused()
  await input.fill('prd.md')
  await input.press('Enter')
  const error = page.getByRole('alert')
  await expect(error).toHaveText('That name is taken')
  const id = await error.getAttribute('id')
  await expect(input).toHaveAttribute('aria-describedby', id!)
  await expectNoA11yViolations(page, { include: '[role="dialog"]' })
})

test('Escape closes the dialog and focus returns to the New document button', async ({ page }) => {
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByRole('button', { name: 'New document' })).toBeFocused()
})
