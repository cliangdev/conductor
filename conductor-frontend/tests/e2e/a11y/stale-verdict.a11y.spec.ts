import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'

// COND-174 (TP-141): the stale flag is text, each compare link's accessible name says which document it
// compares, and the flag itself has no axe violations (light and dark; the rest of the panel has pre-existing ones, out of scope).

test.use({ viewport: { width: 1280, height: 800 } })

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  test(`a11y: stale verdict flag (${mode})`, async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await openRoute(page, '/app/projects/proj-1/engineering/issues/COND-7', { dark })
    const flag = page.getByTestId('reviewer-stale-flag')
    await expect(flag).toContainText('Changed since you reviewed')
    await expect(flag.getByRole('link', { name: 'Compare prd.html, version 4 with version 5' })).toBeVisible()
    await expectNoA11yViolations(page, { include: '[data-testid="reviewer-stale-flag"]', route: `stale-verdict-${mode}` })
  })
}
