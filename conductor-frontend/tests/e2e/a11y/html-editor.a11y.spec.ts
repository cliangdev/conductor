import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { openHtmlEditor } from '../editor'

// The HTML source editor open on a Work Item document: axe scan (WCAG 2.2 AA), accessible name, and no keyboard
// trap. Monaco keeps Tab for indenting; Ctrl+M (Ctrl+Shift+M on a Mac) switches that off so Tab moves focus on (the editor says so above it).
// COND-184 extends this with the live preview.

test.use({ viewport: { width: 1280, height: 800 } })

const URL = '/app/projects/proj-1/engineering/issues/COND-7'

test.beforeEach(async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await openRoute(page, URL)
  await expect(page.getByRole('tab', { name: /prd\.html/ })).toBeVisible()
})

test('a11y: the open HTML editor has no violations and a name', async ({ page }) => {
  const editor = await openHtmlEditor(page)
  await expect(editor.getByRole('textbox', { name: /HTML source of prd\.html/ })).toBeAttached()
  // Scanned on its own: the page around the editor carries the Work Item page's known violations, none inside it.
  await expectNoA11yViolations(page, { include: '[aria-label="Editing prd.html"]' })
})

test('a11y: Tab can leave the HTML editor after Ctrl+M', async ({ page }) => {
  const editor = await openHtmlEditor(page)
  const input = editor.getByRole('textbox', { name: /HTML source of prd\.html/ })
  await input.focus()
  await page.keyboard.press('Control+m')
  await page.keyboard.press('Tab')
  await expect(input).not.toBeFocused()
  await expect(editor.locator('.monaco-editor textarea:focus')).toHaveCount(0)
})
