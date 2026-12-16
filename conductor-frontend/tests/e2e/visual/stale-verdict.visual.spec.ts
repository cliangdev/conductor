import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'

// COND-174 (TP-140): the Reviewers section with "Changed since you reviewed" and its compare link, light and dark.
//   scripts/pw-docker.sh --project=visual tests/e2e/visual/stale-verdict.visual.spec.ts

const SHOT = { animations: 'disabled', caret: 'hide', maxDiffPixelRatio: 0.002 } as const
const URL = '/app/projects/proj-1/engineering/issues/COND-7'

test.use({ viewport: { width: 1280, height: 800 } })

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  test(`stale verdict reviewers section ${mode}`, async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark })
    const flag = page.getByTestId('reviewer-stale-flag')
    await expect(flag.getByText('Changed since you reviewed')).toBeVisible()
    await expect(flag.getByRole('link', { name: /Compare prd\.html/ })).toHaveAttribute('href', '?doc=prd.html&compare=4..5')
    await expect(page.getByTestId('reviewers-section')).toHaveScreenshot(`stale-verdict-reviewers-${mode}.png`, SHOT)
  })
}
