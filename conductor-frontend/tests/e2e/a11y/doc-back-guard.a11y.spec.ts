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
