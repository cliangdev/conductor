import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'

// COND-187: the New Work Item dialog, with the First document field.

test.use({ viewport: { width: 1280, height: 800 } })

test.beforeEach(async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await openRoute(page, '/app/projects/proj-1/engineering/issues')
  await page.getByRole('button', { name: /^New / }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('no axe violations with the dialog open', async ({ page }) => {
  await expectNoA11yViolations(page, { include: '[role="dialog"]' })
})

test('the first document field is labelled and says in text that it is optional', async ({ page }) => {
  const field = page.getByLabel(/^First document/)
  await expect(field).toBeVisible()
  await expect(page.getByText('First document (optional)')).toBeVisible()
  await field.fill('notes.txt')
  await page.getByLabel(/^Title/).fill('Checkout redesign')
  await page.getByRole('button', { name: /^Create / }).click()
  const error = page.getByRole('alert')
  await expect(error).toBeVisible()
  await expect(field).toHaveAttribute('aria-describedby', (await error.getAttribute('id'))!)
  await expectNoA11yViolations(page, { include: '[role="dialog"]' })
})
