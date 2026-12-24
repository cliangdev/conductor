import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { openHtmlEditor } from '../editor'

// The HTML source editor (Monaco) open on a Work Item's prd.html, in light (`vs`) and dark (`vs-dark`). The live
// preview beside it arrives with COND-184, which extends this spec. Baselines are Linux-only; generate them with
// scripts/pw-docker.sh --project=visual --update-snapshots (see pages.visual.spec.ts).

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-7'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  test(`html editor open ${mode}`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark })
    await expect(page.getByRole('tab', { name: /prd\.html/ })).toBeVisible()
    const editor = await openHtmlEditor(page)
    await expect(editor.locator('.monaco-editor')).toHaveClass(dark ? /vs-dark/ : /\bvs\b/)
    // Light looks exactly like html-preview-1280.png (same page, same state), so only that spec keeps the picture;
    // this one still proves the light theme through the class above. Dark has no other picture.
    if (dark) await expect(page).toHaveScreenshot(`html-editor-${mode}.png`, SHOT)
  })
}
