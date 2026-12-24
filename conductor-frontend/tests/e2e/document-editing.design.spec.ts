import path from 'node:path'
import { mkdirSync } from 'node:fs'
import { test, expect, type Browser, type BrowserContext, type Page, type APIRequestContext } from '@playwright/test'
import {
  BACKEND, EVIDENCE_DIR, ensureBackend, addMember, authHeaders, contextFor, createWorkItem, createWorkspace, newActor, openWorkItem, putDoc,
  type Actor, type Ids,
} from './doc-editing-stack'

/**
 * COND-167 design-review screenshots: the new states, light and dark at 1280 px, and three of them at 375 px, taken from
 * the real app on a live stack. This is an evidence generator, not a regression test (nothing is compared), so it only
 * runs when PW_DESIGN_SHOTS=1. Files go to `<PW_EVIDENCE_DIR>/design/<state>-<mode>.png` and are never committed.
 */
test.skip(process.env.PW_DESIGN_SHOTS !== '1', 'evidence run only: set PW_DESIGN_SHOTS=1')
test.describe.configure({ timeout: 600_000 })
test.beforeAll(async ({ request }) => { await ensureBackend(request) })

const DESIGN_DIR = path.join(EVIDENCE_DIR, 'design')
const MODES = ['light', 'dark'] as const
type Mode = (typeof MODES)[number]

const SEED_PRD = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Onboarding PRD</title>
<style>body{font:16px/1.6 system-ui;margin:2rem auto;max-width:40rem}h1{font-size:1.8rem}</style></head>
<body>
<h1>Onboarding PRD</h1>
<p>New members should reach their first saved document in three taps.</p>
<h2>Goals</h2>
<ul><li>Faster first run</li><li>Fewer abandoned setups</li></ul>
</body>
</html>
`
const SEED_MD = '# Test plan\n\n## Cases\n\n- A member edits a line and saves.\n- A second save from an agent causes a conflict.\n'

async function newPage(browser: Browser, actor: Actor, mode: Mode, width: number, height = 800): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await contextFor(browser, actor)
  await ctx.addInitScript((m) => localStorage.setItem('theme', m), mode)
  const page = await ctx.newPage()
  await page.setViewportSize({ width, height })
  await page.emulateMedia({ colorScheme: mode })
  return { ctx, page }
}

const regionOf = (page: Page, name: string) => page.getByRole('region', { name })
const markdownBox = (page: Page, filename: string) => regionOf(page, `Editing ${filename}`).getByRole('textbox')

async function snap(page: Page, state: string, mode: Mode, prefix = '') {
  mkdirSync(DESIGN_DIR, { recursive: true })
  // Let focus rings and caret blink settle before the picture.
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(DESIGN_DIR, `${prefix}${state}-${mode}.png`), animations: 'disabled', caret: 'hide' })
}

async function freshItem(request: APIRequestContext, owner: Actor, projectId: string, title: string) {
  return createWorkItem(request, owner, projectId, title)
}

async function viewOf(page: Page, ids: Ids, query: string) {
  await openWorkItem(page, ids, query)
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 30_000 })
}

for (const mode of MODES) {
  test(`design states, 1280 px ${mode}`, async ({ browser, request }) => {
    const owner = await newActor(request, 'designer')
    const reviewer = await newActor(request, 'reviewer')
    const projectId = await createWorkspace(request, owner, `Design ${mode}`)
    await addMember(request, owner, projectId, reviewer, ['REVIEWER'])
    const { page } = await newPage(browser, owner, mode, 1280)

    // markdown editor open
    const md = await freshItem(request, owner, projectId, 'Test plan for onboarding')
    await putDoc(request, owner, md, 'test-plan.md', SEED_MD, { client: 'cli/0.71.0' })
    await viewOf(page, md, '?doc=test-plan.md')
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(regionOf(page, 'Editing test-plan.md')).toBeVisible()
    await snap(page, 'markdown-editor-open', mode)

    // conflict dialog (an agent saved meanwhile)
    await markdownBox(page, 'test-plan.md').fill(`${SEED_MD}\n- A reviewer sees what changed.\n`)
    const current = await (await request.get(`${BACKEND}/api/v2/projects/${projectId}/work-items/${md.issueId}/documents/by-filename/test-plan.md`, { headers: authHeaders(owner.token) })).json() as { contentHash: string }
    await putDoc(request, owner, md, 'test-plan.md', `${SEED_MD}\n- Added by an agent.\n`, { client: 'cli/0.71.0', baseContentHash: current.contentHash })
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('dialog').getByText('This doc changed since you opened it')).toBeVisible()
    await snap(page, 'conflict-dialog', mode)

    // HTML editor with preview
    const html = await freshItem(request, owner, projectId, 'Onboarding PRD')
    await putDoc(request, owner, html, 'prd.html', SEED_PRD, { client: 'cli/0.71.0' })
    await viewOf(page, html, '?doc=prd.html')
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const htmlEditor = regionOf(page, 'Editing prd.html')
    await expect(htmlEditor.locator('.monaco-editor .view-line').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.frameLocator('iframe[title="HTML preview"]').getByRole('heading', { name: 'Onboarding PRD' })).toBeVisible()
    await snap(page, 'html-editor-with-preview', mode)

    // rename dialog with the commands warning (prd.html is a name Conductor commands look for)
    await viewOf(page, html, '?doc=prd.html')
    await page.getByRole('button', { name: 'Actions for prd.html' }).click()
    await page.getByRole('menuitem', { name: 'Rename…' }).click()
    await expect(page.getByTestId('command-name-warning')).toBeVisible()
    await snap(page, 'rename-dialog-commands-warning', mode)

    // delete confirmation
    await viewOf(page, html, '?doc=prd.html')
    await page.getByRole('button', { name: 'Actions for prd.html' }).click()
    await page.getByRole('menuitem', { name: 'Delete…' }).click()
    await expect(page.getByRole('dialog').getByText('Delete prd.html?')).toBeVisible()
    await snap(page, 'delete-confirmation', mode)

    // deleted-underneath dialog
    const gone = await freshItem(request, owner, projectId, 'Notes that get deleted')
    const goneDoc = await putDoc(request, owner, gone, 'notes.md', '# Notes\n\nSoon gone.\n', { client: 'cli/0.71.0' })
    await viewOf(page, gone, '?doc=notes.md')
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await markdownBox(page, 'notes.md').fill('# Notes\n\nSoon gone, but I kept typing.\n')
    const del = await request.delete(`${BACKEND}/api/v2/projects/${projectId}/work-items/${gone.issueId}/documents/${goneDoc.id}`, { headers: authHeaders(owner.token) })
    expect(del.ok(), await del.text()).toBeTruthy()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('dialog').getByText('This document was deleted')).toBeVisible()
    await snap(page, 'deleted-dialog', mode)

    // draft offer: type, let the draft land in storage, close the page, reopen in the same context
    const draft = await freshItem(request, owner, projectId, 'Draft offer')
    const draftDoc = await putDoc(request, owner, draft, 'notes.md', '# Notes\n\nSaved text.\n', { client: 'cli/0.71.0' })
    await viewOf(page, draft, '?doc=notes.md')
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await markdownBox(page, 'notes.md').fill('# Notes\n\nSaved text.\n\nTyped before the tab closed.\n')
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key) !== null, `doc_draft_${owner.userId}_${draftDoc.id}`)).toBe(true)
    const ctx = page.context()
    await page.close()
    const reopened = await ctx.newPage()
    await reopened.setViewportSize({ width: 1280, height: 800 })
    await viewOf(reopened, draft, '?doc=notes.md')
    await reopened.getByRole('button', { name: 'Edit', exact: true }).click()
    await expect(reopened.getByRole('status').filter({ hasText: 'Restore unsaved changes' })).toBeVisible()
    await snap(reopened, 'draft-offer', mode)

    // new-document dialog
    const blank = await freshItem(request, owner, projectId, 'Adding a second file')
    await putDoc(request, owner, blank, 'prd.md', '# PRD\n', { client: 'cli/0.71.0' })
    await viewOf(reopened, blank, '?doc=prd.md')
    await reopened.getByRole('button', { name: 'New document', exact: true }).click()
    await expect(reopened.getByRole('dialog').getByText('New document').first()).toBeVisible()
    await snap(reopened, 'new-document-dialog', mode)

    // empty documents state
    const empty = await freshItem(request, owner, projectId, 'Nothing here yet')
    await viewOf(reopened, empty, '')
    await expect(reopened.getByText('No documents yet')).toBeVisible()
    await snap(reopened, 'empty-documents-state', mode)

    // title being edited
    await reopened.locator('h1').first().getByRole('button').click()
    await expect(reopened.getByRole('textbox', { name: 'Title' })).toBeFocused()
    await snap(reopened, 'title-being-edited', mode)
    await reopened.keyboard.press('Escape')

    // description editor
    await reopened.getByRole('button', { name: 'Write the description' }).click()
    const description = regionOf(reopened, 'Editing description')
    await expect(description).toBeVisible()
    await description.getByRole('textbox').fill('## Why\n\nA short **description** in Markdown.\n\n- first\n- second\n')
    await description.scrollIntoViewIfNeeded()
    await snap(reopened, 'description-editor', mode)

    // stale-verdict flag with a changed, an added and a removed document
    const stale = await freshItem(request, owner, projectId, 'Stale verdict')
    const prd = await putDoc(request, owner, stale, 'prd.html', SEED_PRD, { client: 'cli/0.71.0' })
    const extra = await putDoc(request, owner, stale, 'research.md', '# Research\n', { client: 'cli/0.71.0' })
    const base = `${BACKEND}/api/v2/projects/${projectId}/work-items/${stale.issueId}`
    expect((await request.post(`${base}/reviewers`, { data: { userId: reviewer.userId }, headers: authHeaders(owner.token) })).ok()).toBeTruthy()
    for (const status of ['IN_REVIEW', 'READY_FOR_DEVELOPMENT', 'IN_PROGRESS', 'CODE_REVIEW']) {
      expect((await request.patch(base, { data: { status }, headers: authHeaders(owner.token) })).ok()).toBeTruthy()
    }
    const verdict = await request.post(`${base}/reviews`, { data: { verdict: 'APPROVED', body: 'Looks right.' }, headers: authHeaders(reviewer.token) })
    expect(verdict.ok(), await verdict.text()).toBeTruthy()
    await putDoc(request, owner, stale, 'prd.html', SEED_PRD.replace('three taps', 'two taps'), { client: 'cli/0.71.0', baseContentHash: prd.contentHash })
    await putDoc(request, owner, stale, 'rollout.md', '# Rollout\n', { client: 'cli/0.71.0' })
    expect((await request.delete(`${base}/documents/${extra.id}`, { headers: authHeaders(owner.token) })).ok()).toBeTruthy()
    const rev = await newPage(browser, reviewer, mode, 1280, 900)
    await viewOf(rev.page, stale, '?doc=prd.html')
    const flag = rev.page.getByTestId('reviewer-stale-flag')
    await expect(flag).toContainText('Changed since you reviewed', { timeout: 30_000 })
    await expect(flag).toContainText('Added')
    await expect(flag).toContainText('Removed')
    await flag.scrollIntoViewIfNeeded()
    await snap(rev.page, 'stale-verdict-flag', mode)
  })

  test(`design states, 375 px ${mode}`, async ({ browser, request }) => {
    const owner = await newActor(request, 'designer')
    const projectId = await createWorkspace(request, owner, `Design 375 ${mode}`)
    const { page } = await newPage(browser, owner, mode, 375, 812)

    const doc = await freshItem(request, owner, projectId, 'Onboarding PRD')
    await putDoc(request, owner, doc, 'prd.html', SEED_PRD, { client: 'cli/0.71.0' })
    await viewOf(page, doc, '?doc=prd.html')
    await expect(page.locator('iframe').first()).toBeVisible()
    await snap(page, 'document-view', mode, 'mobile-375-')

    const empty = await freshItem(request, owner, projectId, 'Nothing here yet')
    await viewOf(page, empty, '')
    await expect(page.getByText('No documents yet')).toBeVisible()
    await snap(page, 'empty-state', mode, 'mobile-375-')

    const described = await freshItem(request, owner, projectId, 'Described item')
    await viewOf(page, described, '')
    await page.getByRole('button', { name: 'Write the description' }).click()
    await expect(page.getByRole('textbox').first()).toBeVisible()
    await page.getByRole('textbox').first().fill('## Why\n\nA short description.\n')
    await snap(page, 'description-editor', mode, 'mobile-375-')
  })
}
