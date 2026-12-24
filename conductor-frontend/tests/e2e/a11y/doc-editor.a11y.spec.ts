import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { openDocEditor } from '../editor'

// The Markdown editor open on a Work Item document: axe scan (WCAG 2.2 AA), accessible name, keyboard use, focus return.

test.use({ viewport: { width: 1280, height: 800 } })

const URL = '/app/projects/proj-1/engineering/issues/COND-1'

test.beforeEach(async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await openRoute(page, URL)
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
})

test('a11y: the open editor has no violations and a name', async ({ page }) => {
  await openDocEditor(page)
  await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeVisible()
  // The page around the editor carries the Work Item page's known violations (none are inside the editor).
  await expectNoA11yViolations(page, { route: 'work-item-detail' })
})

test('Edit, type and Save by keyboard; focus returns to Edit', async ({ page }) => {
  const edit = page.getByRole('button', { name: 'Edit', exact: true })
  await edit.focus()
  await page.keyboard.press('Enter')
  await page.getByRole('region', { name: 'Editing prd.md' }).getByRole('textbox').focus()
  await page.keyboard.type(' typed')
  await page.getByRole('button', { name: 'Save' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeHidden()
  await expect(edit).toBeFocused()
})

test('Cancel returns focus to Edit', async ({ page }) => {
  await openDocEditor(page)
  await page.getByRole('button', { name: 'Cancel' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeHidden()
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeFocused()
})
