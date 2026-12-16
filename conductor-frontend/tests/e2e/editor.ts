import { expect, type Page } from '@playwright/test'

/** Opens the Markdown editor on the Work Item page that is already showing prd.md, and waits for it. */
export async function openDocEditor(page: Page) {
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeVisible()
}

/**
 * Holds every save of prd.md until `release()` is called, so the pending state can be looked at. The answer
 * carries the CORS headers the mocked API sends.
 */
export async function holdSaves(page: Page) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let puts = 0
  await page.route(/\/documents\/prd\.md$/, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    puts += 1
    await gate
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' },
      body: JSON.stringify({ id: 'doc-prd', filename: 'prd.md', contentHash: 'h2' }),
    })
  })
  return { release, puts: () => puts }
}

/** Opens the HTML source editor on the Work Item page that is already showing prd.html, and waits for Monaco to draw it. */
export async function openHtmlEditor(page: Page) {
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const editor = page.getByRole('region', { name: 'Editing prd.html' })
  await expect(editor).toBeVisible()
  await expect(editor.locator('.monaco-editor .view-line').first()).toBeVisible({ timeout: 30000 })
  await expect(editor.getByText('Three taps.', { exact: false })).toBeVisible()
  return editor
}
