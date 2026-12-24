import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// The New document dialog: empty, the "That name is taken" error and the allowed-names error.
// Baselines are Linux-only; generate them with scripts/pw-docker.sh --project=visual --update-snapshots.

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-1'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  for (const state of ['empty', 'taken', 'invalid'] as const) {
    test(`new document dialog ${state} ${mode}`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await installMockApp(context, baseURL!)
      await openRoute(page, URL, { dark })
      await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
      await page.getByRole('button', { name: 'New document' }).click()
      const input = page.getByLabel('Filename')
      await expect(input).toBeVisible()
      if (state !== 'empty') {
        await input.fill(state === 'taken' ? 'prd.md' : 'notes.txt')
        await page.getByRole('button', { name: 'Create' }).click()
        await expect(page.getByRole('alert')).toHaveText(
          state === 'taken'
            ? 'That name is taken'
            : 'Use a name ending in .md or .html, up to 255 bytes, without / \\ .. or control characters.',
        )
      }
      await expect(page).toHaveScreenshot(`new-document-${state}-${mode}.png`, SHOT)
    })
  }
}
