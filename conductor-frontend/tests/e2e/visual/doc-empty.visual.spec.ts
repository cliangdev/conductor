import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// The empty document state: an Editor sees New document and Upload, a Reviewer sees it read-only.
// Baselines are Linux-only; generate them with scripts/pw-docker.sh --project=visual --update-snapshots.

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-10'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  for (const who of ['editor', 'reviewer'] as const) {
    test(`empty document state ${who} ${mode}`, async ({ page, context, baseURL }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await installMockApp(context, baseURL!)
      if (who === 'reviewer') {
        await page.route(/\/members$/, (route) => route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
          body: JSON.stringify([
            { userId: 'user-1', name: 'Pat Example', email: 'pat@example.com', avatarUrl: null, joinedAt: '2026-12-01T00:00:00.000Z', roles: ['REVIEWER'] },
            { userId: 'user-2', name: 'Sam Reviewer', email: 'sam@example.com', avatarUrl: null, joinedAt: '2026-12-01T00:00:00.000Z', roles: ['REVIEWER'] },
          ]),
        }))
      }
      await openRoute(page, URL, { dark })
      await expect(page.getByRole('heading', { name: 'No documents yet' })).toBeVisible()
      if (who === 'editor') await expect(page.getByRole('button', { name: 'New document' }).first()).toBeVisible()
      else await expect(page.getByRole('button', { name: 'New document' })).toHaveCount(0)
      // Settled: the creator line has resolved and the properties panel has no loading skeleton left.
      await expect(page.getByText(/Created by Sam Reviewer/)).toBeVisible()
      await expect(page.getByText('Blocked by')).toBeVisible()
      await expect(page.locator('[data-slot="skeleton"], .animate-pulse')).toHaveCount(0)
      await expect(page).toHaveScreenshot(`doc-empty-${who}-${mode}.png`, SHOT)
    })
  }
}

// TP-180: on a phone the only action says what it does and is a 44px tap target (docs/design-system.md, Mobile).
test('empty document state editor phone light', async ({ page, context, baseURL }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await installMockApp(context, baseURL!)
  await openRoute(page, URL)
  await expect(page.getByRole('heading', { name: 'No documents yet' })).toBeVisible()
  const upload = page.getByRole('button', { name: 'Upload document' })
  await expect(upload).toBeVisible()
  await expect(upload).toContainText('Upload document')
  await expect(page.getByText('Upload document', { exact: true })).toBeVisible()
  const box = await upload.boundingBox()
  expect(box!.height).toBeGreaterThanOrEqual(44)
  await expect(page.getByText(/Created by Sam Reviewer/)).toBeVisible()
  await expect(page.locator('[data-slot="skeleton"], .animate-pulse')).toHaveCount(0)
  await expect(page).toHaveScreenshot('doc-empty-editor-phone-light.png', SHOT)
})
