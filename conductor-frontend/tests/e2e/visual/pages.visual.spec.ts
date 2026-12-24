import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { PAGES } from '../pages'

// Visual baselines of the pages that exercise every shared primitive. The API is mocked in the browser
// (see mobile/mock-api.ts) and the clock is pinned, so the run needs no backend. Baselines are Linux-only
// and gate CI: they are produced in the pinned Playwright Docker image, never on a laptop.
//   scripts/pw-docker.sh --project=visual                    check
//   scripts/pw-docker.sh --project=visual --update-snapshots  accept an intended visual change, commit the PNGs

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const

async function ready(page: import('@playwright/test').Page, text: string) {
  await expect(page.locator('main').getByText(text).filter({ visible: true }).first()).toBeVisible()
}

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  test.describe(`desktop 1280x800 ${mode}`, () => {
    test.use({ viewport: { width: 1280, height: 800 } })
    for (const { name, url, ready: text } of PAGES) {
      test(name, async ({ page, context, baseURL }) => {
        await installMockApp(context, baseURL!)
        await openRoute(page, url, { dark })
        await ready(page, text)
        if (name === 'work-item-detail') {
          // The Editor controls and the properties fill in after the heading: shoot only the finished page.
          await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
          await expect(page.getByRole('button', { name: 'New document' })).toBeVisible()
          await expect(page.getByText('Parent', { exact: true })).toBeVisible()
          // One skeleton never goes: the mock API has no dependencies answer for this Work Item (COND-1), so the
          // "Blocked by" row stays on its placeholder in every picture of it. Any second one is still loading.
          await expect.poll(() => page.locator('[data-slot="skeleton"], .animate-pulse').count()).toBeLessThanOrEqual(1)
        }
        if (name === 'settings-members-invite') {
          await page.getByRole('button', { name: /invite member/i }).first().click()
          await expect(page.getByRole('dialog')).toBeVisible()
        }
        await expect(page).toHaveScreenshot(`${name}-${mode}.png`, SHOT)
      })
    }
  })
}

test.describe('phone 375x667 light', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 })
  test('work-item-detail', async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await openRoute(page, PAGES[1].url)
    await ready(page, PAGES[1].ready)
    await expect(page).toHaveScreenshot('work-item-detail-phone-light.png', SHOT)
  })
})
