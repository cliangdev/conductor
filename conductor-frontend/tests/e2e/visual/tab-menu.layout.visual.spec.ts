import { expect, test } from '@playwright/test'
import { installMockApp, openRoute } from '../mobile/mock-api'
import { measureOverflow } from '../mobile/overflow'

// TP-136: the tab strip with menu triggers and "+N more" fits with no sideways overflow or overlap. Assertions only.
const URL = '/app/projects/proj-1/engineering/issues/COND-11'

for (const width of [1280, 820, 375]) {
  test(`tab strip fits at ${width}px`, async ({ page, context, baseURL }) => {
    await page.setViewportSize({ width, height: 900 })
    await installMockApp(context, baseURL!)
    await openRoute(page, URL)
    await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
    await expect(page.locator('.animate-pulse')).toHaveCount(0)
    const overflow = await measureOverflow(page)
    expect(overflow.ok, JSON.stringify(overflow)).toBe(true)

    // No two visible tab-strip controls overlap.
    const boxes = await page.locator('[role="tablist"] [role="tab"], [role="tablist"] button[aria-label^="Actions for"]').evaluateAll(
      (els) => els.map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
        .map((r) => ({ l: r.left, r: r.right, t: r.top, b: r.bottom })),
    )
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j]
        const overlap = a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1
        expect(overlap, `controls ${i} and ${j} overlap`).toBe(false)
      }
    }
    // The menu triggers are a desktop control: a phone keeps its tabs unchanged.
    const triggers = page.getByRole('button', { name: /^Actions for / })
    if (width >= 768) await expect(triggers.first()).toBeVisible()
    else await expect(triggers).toHaveCount(0)
  })
}
