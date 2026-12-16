import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { holdSaves, openDocEditor } from '../editor'

// The Markdown editor open on a Work Item document, and its Save-pending state. Baselines are Linux-only; generate
// them with scripts/pw-docker.sh --project=visual --update-snapshots (see pages.visual.spec.ts).

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-1'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  test(`doc editor open ${mode}`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark })
    await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
    await openDocEditor(page)
    await expect(page.getByRole('button', { name: 'Save' })).toBeVisible()
    await expect(page).toHaveScreenshot(`doc-editor-${mode}.png`, SHOT)
  })

  test(`doc editor save pending ${mode}`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await installMockApp(context, baseURL!)
    const saves = await holdSaves(page)
    await openRoute(page, URL, { dark })
    await openDocEditor(page)
    await page.getByRole('region', { name: 'Editing prd.md' }).getByRole('textbox').fill('# Changed\n\nA new line.')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled()
    await expect(page).toHaveScreenshot(`doc-editor-saving-${mode}.png`, SHOT)
    saves.release()
    await expect(page.getByRole('region', { name: 'Editing prd.md' })).toBeHidden()
  })
}
