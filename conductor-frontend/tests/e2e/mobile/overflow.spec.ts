import { expect, test } from '@playwright/test'
import { ROUTE_MANIFEST, ROUTE_VARIANTS, resolveRoute } from '../routes.manifest'
import { assertNoCrash, installMockApp, openRoute, trackPageErrors } from './mock-api'
import { measureOverflow } from './overflow'

test.describe('overflow check itself', () => {
  test('passes on a page that fits and fails on an injected wide element', async ({ page }) => {
    await page.setContent('<meta name="viewport" content="width=device-width"><main style="width:100%"><p>fits</p></main>')
    expect((await measureOverflow(page)).ok).toBe(true)

    await page.evaluate(() => {
      const wide = document.createElement('div')
      wide.style.width = '900px'
      wide.textContent = 'wide'
      document.querySelector('main')!.appendChild(wide)
    })
    const after = await measureOverflow(page)
    expect(after.ok).toBe(false)
    expect(after.offenders.length).toBeGreaterThan(0)
  })
})

for (const mode of ['light', 'dark'] as const) {
  test.describe(`no horizontal overflow (${mode})`, () => {
    test.beforeEach(async ({ context, baseURL }) => {
      await installMockApp(context, baseURL!)
    })

    const entries = [
      ...ROUTE_MANIFEST.map((e) => ({ ...e, search: '', open: undefined as ((page: import('@playwright/test').Page) => Promise<void>) | undefined, title: e.route, minWidth: undefined as number | undefined })),
      ...ROUTE_VARIANTS.map((v) => ({ route: v.route, search: v.search, open: v.open, title: `${v.route}${v.search} (${v.name})`, minWidth: v.minWidth, skip: undefined, knownPageError: undefined })),
    ]
    for (const { route, search, title, skip, knownPageError, open, minWidth } of entries) {
      test(title, async ({ page }, testInfo) => {
        test.skip(!!skip, skip)
        test.skip(minWidth !== undefined && (page.viewportSize()?.width ?? 0) < minWidth, 'Editing is desktop-only (≥768px)')
        const pageErrors = trackPageErrors(page)
        await openRoute(page, resolveRoute(route) + search, { dark: mode === 'dark' })
        await open?.(page)
        await assertNoCrash(page, pageErrors, route, knownPageError ? [knownPageError.pattern] : [], (msgs) =>
          testInfo.annotations.push({ type: 'hydration-mismatch', description: msgs.join(' | ') }),
        )
        const m = await measureOverflow(page)
        if (!m.ok) {
          await testInfo.attach('overflow-screenshot', {
            body: await page.screenshot({ fullPage: false }),
            contentType: 'image/png',
          })
        }
        expect(m, `${route} overflows ${m.innerWidth}px: doc ${m.docScrollWidth}, main ${m.mainScrollWidth}/${m.mainClientWidth}, offenders: ${m.offenders.join(' | ')}`).toMatchObject({ ok: true })
      })
    }
  })
}
