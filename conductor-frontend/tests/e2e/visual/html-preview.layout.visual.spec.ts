import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { openHtmlEditor } from '../editor'

// TP-126: the HTML source and its live preview side by side. No sideways overflow, and the preview never covers
// the Save controls. Baselines are Linux-only (scripts/pw-docker.sh).

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-7'

for (const width of [1280, 820]) {
  test(`html editor with preview at ${width}px`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 800 })
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark: false })
    await expect(page.getByRole('tab', { name: /prd\.html/ })).toBeVisible()
    const editor = await openHtmlEditor(page)
    const preview = editor.locator('iframe[title="HTML preview"]')
    await expect(preview).toBeVisible()
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(overflow).toBeLessThanOrEqual(0)
    const save = await editor.getByRole('button', { name: 'Save', exact: true }).boundingBox()
    const frame = await preview.boundingBox()
    expect(save && frame && save.y + save.height <= frame.y).toBe(true)
    await expect(page).toHaveScreenshot(`html-preview-${width}.png`, SHOT)
  })
}
