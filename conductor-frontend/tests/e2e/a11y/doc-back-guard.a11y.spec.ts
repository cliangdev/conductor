import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { openDocEditor } from '../editor'
import { editorBox } from '../doc-conflict'

// COND-180: the browser's Back button, pressed with unsaved editor text, asks first (real browser, real Next router).

test.use({ viewport: { width: 1280, height: 800 } })

const LIST = '/app/projects/proj-1/engineering/issues'
const ITEM = /\/issues\/COND-1(\?.*)?$/

async function typeInEditorFromTheList(page: import('@playwright/test').Page) {
  await openRoute(page, LIST)
  await page.getByRole('link', { name: /Mobile-friendly Conductor UI/ }).first().click()
  await expect(page).toHaveURL(ITEM)
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
  await openDocEditor(page)
  await editorBox(page).fill('# Changed\n\nMy edit.')
}

test.beforeEach(async ({ context, baseURL }) => {
  await installMockApp(context, baseURL!)
})

test('Back with unsaved text asks first; Keep editing keeps the text and the page', async ({ page }) => {
  await typeInEditorFromTheList(page)
  await page.goBack()
  await expect(page.getByRole('dialog').getByText('Discard unsaved changes?')).toBeVisible()
  await expect(page).toHaveURL(ITEM)
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect(page).toHaveURL(ITEM)
  await expect(editorBox(page)).toHaveValue('# Changed\n\nMy edit.')
  // The guard is back in place: Back asks again.
  await page.goBack()
  await expect(page.getByRole('dialog').getByText('Discard unsaved changes?')).toBeVisible()
})

test('Discard after Back goes where Back would have gone', async ({ page }) => {
  await typeInEditorFromTheList(page)
  await page.goBack()
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(page).toHaveURL(/\/issues$/)
})

test('Cancel with confirmed discard leaves no extra history entry', async ({ page }) => {
  await typeInEditorFromTheList(page)
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Discard' }).click()
  await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeHidden()
  await page.goBack()
  await expect(page).toHaveURL(/\/issues$/)
})

test('Discard on a link follows it, and one Back returns to the Work Item', async ({ page }) => {
  await typeInEditorFromTheList(page)
  await page.getByRole('link', { name: 'Issues', exact: true }).first().click()
  await page.getByRole('dialog').getByRole('button', { name: 'Discard' }).click()
  await expect(page).toHaveURL(/\/issues$/)
  await page.goBack()
  await expect(page).toHaveURL(ITEM)
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
})

// TP-172: the Work Item is the first history entry (a shared link opened in a new tab): there is nothing to go back to.
test('Back then Discard on the first history entry closes the editor in place, and the guard works again', async ({ page: opener }) => {
  // A link opened in a new tab: a popup's first entry is the page itself.
  await openRoute(opener, LIST)
  const [page] = await Promise.all([
    opener.waitForEvent('popup'),
    opener.evaluate(() => { window.open('/app/projects/proj-1/engineering/issues/COND-1') }),
  ])
  await page.waitForLoadState('networkidle')
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
  expect(await page.evaluate(() => window.history.length)).toBe(1)
  await openDocEditor(page)
  await editorBox(page).fill('# Changed\n\nMy edit.')
  await page.goBack()
  await expect(page.getByRole('dialog').getByText('Discard unsaved changes?')).toBeVisible()
  await page.getByRole('button', { name: 'Discard' }).click()
  await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeHidden()
  await expect(page).toHaveURL(ITEM)
  expect(await page.evaluate(() => window.history.state?.__conductorUnsavedGuard ?? false)).toBe(false)

  await openDocEditor(page)
  await editorBox(page).fill('# Again')
  await page.goBack()
  await expect(page.getByRole('dialog').getByText('Discard unsaved changes?')).toBeVisible()
})

// TP-173: Discard on a tab switch must leave the address bar naming the document that is shown.
test('Discard on a tab switch: the address bar, a reload and one Back all agree with the page', async ({ page }) => {
  await openRoute(page, '/app/projects/proj-1/engineering/issues')
  await page.goto('/app/projects/proj-1/engineering/issues/COND-11?doc=prd.md')
  await page.waitForLoadState('networkidle')
  await openDocEditor(page)
  await editorBox(page).fill('# Changed\n\nMy edit.')
  await page.getByRole('tab', { name: /notes\.md/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Discard' }).click()
  await expect(page.getByRole('tab', { name: /notes\.md/ })).toHaveAttribute('aria-selected', 'true')
  // The guard's own entry is taken off by a Back that lands a moment later: wait for it before reading the address.
  await expect.poll(() => page.evaluate(() => window.history.state?.__conductorUnsavedGuard ?? false)).toBe(false)
  await expect(page).toHaveURL(/doc=notes\.md/)
  await page.reload()
  await expect(page.getByRole('tab', { name: /notes\.md/ })).toHaveAttribute('aria-selected', 'true')
  await page.goBack()
  await expect(page).toHaveURL(/\/issues$/)
})
