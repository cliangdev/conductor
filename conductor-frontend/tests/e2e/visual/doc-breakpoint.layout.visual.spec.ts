import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { measureOverflow } from '../mobile/overflow'

// COND-179 (TP-123): the real 768px breakpoint for the Edit control. No screenshots; assertions only.
const URL = '/app/projects/proj-1/engineering/issues/COND-1'

for (const [width, shows] of [[767, false], [768, true]] as const) {
  test(`Edit control ${shows ? 'shows' : 'is absent'} at ${width}px and the document reads without sideways overflow`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 900 })
    await installMockApp(context, baseURL!)
    await openRoute(page, URL)
    await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
    await expect(page.getByRole('button', { name: 'History' })).toBeVisible()
    const edit = page.getByRole('button', { name: 'Edit', exact: true })
    if (shows) await expect(edit).toBeVisible()
    else await expect(edit).toHaveCount(0)
    const overflow = await measureOverflow(page)
    expect(overflow.ok, JSON.stringify(overflow)).toBe(true)
  })
}
