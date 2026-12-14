import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'

test.describe('a11y check itself', () => {
  const addUnnamedButton = (page: import('@playwright/test').Page, id: string) =>
    page.evaluate((id) => {
      const b = document.createElement('button')
      b.id = id
      b.style.cssText = 'width:44px;height:44px'
      document.querySelector('main')!.appendChild(b)
    }, id)

  test.beforeEach(async ({ page }) => {
    await page.setContent('<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>Clean</h1><button>Save</button></main></body></html>')
  })

  test('passes on a clean page and fails on an unnamed button', async ({ page }) => {
    await expectNoA11yViolations(page)
    await addUnnamedButton(page, 'a')
    await expect(expectNoA11yViolations(page)).rejects.toThrow(/button-name[\s\S]*"#a"/)
  })

  test('a known violation tolerates only its listed element, not the whole rule', async ({ page }) => {
    const known = [{ rule: 'button-name', targets: ['#a'], reason: 'self-check' }]
    await addUnnamedButton(page, 'a')
    await expectNoA11yViolations(page, { known })

    await addUnnamedButton(page, 'b')
    const err = expectNoA11yViolations(page, { known })
    await expect(err).rejects.toThrow(/"#b"/)
    await expect(expectNoA11yViolations(page, { known })).rejects.not.toThrow(/"#a"/)
  })

  test('an entry whose element no longer violates fails as stale', async ({ page }) => {
    const known = [{ rule: 'button-name', targets: ['#gone'], reason: 'self-check' }]
    await expect(expectNoA11yViolations(page, { known })).rejects.toThrow(/stale[\s\S]*button-name @ #gone/)
  })
})
