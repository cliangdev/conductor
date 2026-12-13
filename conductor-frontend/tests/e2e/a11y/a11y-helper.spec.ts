import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'

test.describe('a11y check itself', () => {
  test('passes on a clean page and fails on an unnamed button', async ({ page }) => {
    await page.setContent('<!doctype html><html lang="en"><head><title>t</title></head><body><main><h1>Clean</h1><button>Save</button></main></body></html>')
    await expectNoA11yViolations(page)

    await page.evaluate(() => {
      const b = document.createElement('button')
      b.style.cssText = 'width:44px;height:44px'
      document.querySelector('main')!.appendChild(b)
    })
    await expect(expectNoA11yViolations(page)).rejects.toThrow(/button-name/)
    await expectNoA11yViolations(page, { allow: ['button-name'] })
  })
})
