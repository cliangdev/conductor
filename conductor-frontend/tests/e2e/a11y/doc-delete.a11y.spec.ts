import { expect, test, type BrowserContext } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, MOCK_API_ORIGIN, openRoute, TAB_MENU_DOCS } from '../mobile/mock-api'

// TP-139: the delete confirmation is clean, Escape cancels, focus starts on Cancel, and after a delete focus lands
// on the tab that opened (or New document when none is left). The mock's DELETE is overridden here, for this spec
// only, so the list really loses the document.
test.use({ viewport: { width: 1280, height: 800 } })

const ROUTE = '/app/projects/proj-1/engineering/issues/COND-11'
const LONG_NAME = `${'a'.repeat(97)}.md`

async function deletableDocuments(context: BrowserContext, docs: typeof TAB_MENU_DOCS) {
  const deleted = new Set<string>()
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }
  await context.route(/\/work-items\/wi-11\/documents(\/[^/?]+)?(\?.*)?$/, async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== MOCK_API_ORIGIN) return route.fallback()
    const id = url.pathname.split('/documents/')[1]
    if (req.method() === 'DELETE') {
      deleted.add(id)
      return route.fulfill({ status: 204, headers: cors })
    }
    if (req.method() === 'GET' && !id) {
      return route.fulfill({
        status: 200, contentType: 'application/json', headers: cors,
        body: JSON.stringify(docs.filter((d) => !deleted.has(d.id))),
      })
    }
    return route.fallback()
  })
}

async function open(page: import('@playwright/test').Page, context: BrowserContext, baseURL: string, docs = TAB_MENU_DOCS) {
  await installMockApp(context, baseURL)
  await deletableDocuments(context, docs)
  await openRoute(page, ROUTE)
  await expect(page.getByRole('tab', { name: docs[0].filename })).toBeVisible()
}

async function askToDelete(page: import('@playwright/test').Page, filename: string) {
  await page.getByRole('button', { name: `Actions for ${filename}` }).click()
  await page.getByRole('menuitem', { name: /Delete/ }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
}

test.describe('the confirmation', () => {
  test.beforeEach(async ({ page, context, baseURL }) => {
    await open(page, context, baseURL!)
    await askToDelete(page, 'notes.md')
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
})

test('deleting the open tab leaves focus on the next tab', async ({ page, context, baseURL }) => {
  await open(page, context, baseURL!)
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toHaveAttribute('aria-selected', 'true')
  await askToDelete(page, 'prd.md')
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByRole('tab', { name: /prd\.md/ })).toHaveCount(0)
  const next = page.getByRole('tab', { name: /notes\.md/ })
  await expect(next).toHaveAttribute('aria-selected', 'true')
  await expect(next).toBeFocused()
})

test('deleting the last document leaves focus on New document in the empty state', async ({ page, context, baseURL }) => {
  await open(page, context, baseURL!, TAB_MENU_DOCS.slice(0, 1))
  await askToDelete(page, 'prd.md')
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  const newDocument = page.getByRole('button', { name: /New document/ })
  await expect(newDocument).toBeVisible()
  await expect(newDocument).toBeFocused()
})

test('a 100-character filename wraps inside the dialog', async ({ page, context, baseURL }) => {
  expect(LONG_NAME).toHaveLength(100)
  const docs = [TAB_MENU_DOCS[0], { ...TAB_MENU_DOCS[1], filename: LONG_NAME }]
  await open(page, context, baseURL!, docs)
  await askToDelete(page, LONG_NAME)
  const dialog = page.getByRole('dialog')
  const box = await dialog.boundingBox()
  const heading = await dialog.getByRole('heading').boundingBox()
  const body = await dialog.getByText(/moves to Trash/).boundingBox()
  for (const part of [heading, body]) {
    expect(part!.x).toBeGreaterThanOrEqual(box!.x)
    expect(part!.x + part!.width).toBeLessThanOrEqual(box!.x + box!.width)
  }
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})
