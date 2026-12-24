import { expect, test } from '@playwright/test'
import { expectNoA11yViolations } from '../a11y'
import { installMockApp, openRoute } from '../mobile/mock-api'

// COND-178 (TP-143): the title input has an accessible name; the editable title can be reached and
// opened by keyboard focus, not only by hover; Enter, Escape and focus return work by keyboard.

test.use({ viewport: { width: 1280, height: 800 } })

const URL = '/app/projects/proj-1/engineering/issues/COND-8'

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light'
  test(`a11y: title edit (${mode})`, async ({ page, context, baseURL }) => {
    await installMockApp(context, baseURL!)
    await openRoute(page, URL, { dark })
    const title = page.getByRole('button', { name: 'Wire the checkout button' })
    await title.focus()
    await page.keyboard.press('Enter')
    const input = page.getByRole('textbox', { name: 'Title' })
    await expect(input).toBeFocused()
    await expectNoA11yViolations(page, { include: 'h1', route: `title-edit-${mode}` })
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Wire the checkout button' })).toBeFocused()
  })
}

test('a11y: Enter saves the title and returns focus to it', async ({ page, context, baseURL }) => {
  const requests: { method: string; path: string; body: unknown }[] = []
  await installMockApp(context, baseURL!, { requests })
  await openRoute(page, URL)
  await page.getByRole('button', { name: 'Wire the checkout button' }).focus()
  await page.keyboard.press('Enter')
  await page.getByRole('textbox', { name: 'Title' }).fill('Wire up checkout')
  await page.keyboard.press('Enter')
  await expect.poll(() => requests.find((r) => r.method === 'PATCH')?.body).toMatchObject({ title: 'Wire up checkout' })
  await expect(page.getByRole('button', { name: 'Wire up checkout' })).toBeFocused()
})
