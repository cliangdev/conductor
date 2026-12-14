import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { PAGES } from '../pages'

// axe-core scans on the 1280px desktop pages with the API mocked in the browser (no backend). axe skips
// hidden regions, so each dialog is scanned while it is open. Known violations: see KNOWN_VIOLATIONS in ../a11y.ts.

test.use({ viewport: { width: 1280, height: 800 } })

async function open(page: import('@playwright/test').Page, url: string, ready: string, dark: boolean) {
  await openRoute(page, url, { dark })
  await expect(page.locator('main').getByText(ready).filter({ visible: true }).first()).toBeVisible()
}

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  for (const { name, url, ready } of PAGES) {
    // Light for every page; dark for the Work Item detail page (the densest, with the most colour pairs).
    if (dark && name !== 'work-item-detail') continue
    const route = dark ? `${name}-dark` : name
    test(`a11y: ${name} (${mode})`, async ({ page, context, baseURL }) => {
      await installMockApp(context, baseURL!)
      await open(page, url, ready, dark)
      await expectNoA11yViolations(page, { route })

      if (name === 'settings-members-invite') {
        await page.getByRole('button', { name: /invite member/i }).first().click()
        await expect(page.getByRole('dialog')).toBeVisible()
        await expectNoA11yViolations(page, { route: `${route}-invite-dialog` })
      }
    })
  }
}
