import { expect, type Page } from '@playwright/test'
import { openDocEditor } from './editor'

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }

/** Every save of prd.md is refused with a 409; `currentContentHash` is named unless `deleted` (the document is gone). */
export async function refuseSaves(page: Page, deleted: boolean) {
  await page.route(/\/documents\/prd\.md$/, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback()
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      headers: CORS,
      body: JSON.stringify(deleted ? { detail: 'gone' } : { detail: 'changed', currentContentHash: 'h9' }),
    })
  })
}

export const editorBox = (page: Page) => page.getByRole('region', { name: 'Editing prd.md' }).getByRole('textbox')

/** Opens the editor, types, and gets one of the three prompts on screen. */
export async function openPrompt(page: Page, kind: 'conflict' | 'deleted' | 'unsaved') {
  if (kind !== 'unsaved') await refuseSaves(page, kind === 'deleted')
  await openDocEditor(page)
  await editorBox(page).fill('# Changed\n\nMy edit.')
  if (kind === 'unsaved') {
    await page.getByRole('tab', { name: 'Activity' }).click()
  } else {
    await page.getByRole('button', { name: 'Save' }).click()
  }
  const title = { conflict: 'This doc changed since you opened it', deleted: 'This document was deleted', unsaved: 'Discard unsaved changes?' }[kind]
  await expect(page.getByRole('dialog').getByText(title)).toBeVisible()
}
