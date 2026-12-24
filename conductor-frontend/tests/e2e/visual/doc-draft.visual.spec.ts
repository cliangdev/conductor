import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { openEditorWithOffer, seedDraft } from '../doc-draft'

// The restore offer at the top of the Work Item editor, for a draft of the current version and for a stale one.
// Baselines are Linux-only; generate them with scripts/pw-docker.sh --project=visual --update-snapshots.

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-1'

test.use({ locale: 'en-US', timezoneId: 'UTC' })

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  for (const stale of [false, true]) {
    const kind = stale ? 'stale' : 'fresh'
    test(`doc draft offer ${kind} ${mode}`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await installMockApp(context, baseURL!)
      await seedDraft(page, { stale })
      await openRoute(page, URL, { dark })
      await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
      await expect(page.getByText(/Created by Sam Reviewer/)).toBeVisible()
      await openEditorWithOffer(page)
      await expect(page.getByText('Restore unsaved changes from Dec 14, 2026, 10:29 AM?')).toBeVisible()
      // The note is what tells the two variants apart: never take the shot of one while the other is on screen.
      const note = page.getByText('The document changed since this draft; saving will ask you to choose.')
      if (stale) await expect(note).toBeVisible()
      else await expect(note).toHaveCount(0)
      await expect(page).toHaveScreenshot(`doc-draft-${kind}-${mode}.png`, SHOT)
    })
  }
}
