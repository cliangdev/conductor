import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { openHtmlEditor } from '../editor'

// TP-178: single-key page shortcuts (F for Full view, j/k for comment threads) must ignore the real Monaco editor,
// whose input element is not an input, textarea or contenteditable. Real Monaco, not a mock.
test.use({ viewport: { width: 1280, height: 800 } })

test('typing f, F, j and k in the HTML source editor types them and opens nothing', async ({ page, context, baseURL }) => {
  await installMockApp(context, baseURL!)
  await openRoute(page, '/app/projects/proj-1/engineering/issues/COND-7')
  await expect(page.getByRole('tab', { name: /prd\.html/ })).toBeVisible()
  const editor = await openHtmlEditor(page)
  const before = await page.evaluate(() => (window as unknown as { monaco: { editor: { getModels: () => { getValue: () => string }[] } } }).monaco.editor.getModels()[0].getValue())
  await editor.locator('.monaco-editor .view-lines').click()
  await page.keyboard.press('ControlOrMeta+End')
  await page.keyboard.type('Before and after, Fun jokes', { delay: 40 })
  const after = await page.evaluate(() => (window as unknown as { monaco: { editor: { getModels: () => { getValue: () => string }[] } } }).monaco.editor.getModels()[0].getValue())
  expect(after).toBe(before + 'Before and after, Fun jokes')
  await expect(page.getByRole('button', { name: /Exit full view/ })).toHaveCount(0)
  expect(await page.evaluate(() => !!document.activeElement?.closest('.monaco-editor'))).toBe(true)
})
