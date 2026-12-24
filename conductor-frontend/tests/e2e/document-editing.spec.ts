import { test, expect, type Browser, type BrowserContext, type Page, type APIRequestContext } from '@playwright/test'
import {
  BACKEND, addMember, ensureBackend, authHeaders, contextFor, createWorkItem, createWorkspace, listDocs, listVersions, newActor, openInNewPage,
  openWorkItem, putDoc, readDoc, readVersion, renameViaApi, seedWorkItem, shooter, type Actor, type Ids,
} from './doc-editing-stack'
import { expectViewing, pickRowAction, versionRow } from './history-ui'

/**
 * COND-167 journeys, end to end on a live stack: edit and save documents (Markdown and HTML), conflicts, browser
 * drafts, the document lifecycle (new, rename, delete, restore), rename while editing, "Changed since you reviewed",
 * Work Item fields, the Reviewer-only view and a keyboard-only pass.
 *
 * Every test makes its own people, Workspace and Work Item through the API and drives the page as one of them in its
 * own browser context, so none depends on another's data or on order. PW_BACKEND names the backend; without it :8080 then
 * :8090 (the docker compose mapping) are tried, and the run fails at once if neither answers. Screenshots of each step go under PW_EVIDENCE_DIR (never committed).
 */
test.describe.configure({ timeout: 120_000 })
test.use({ viewport: { width: 1440, height: 900 } })
test.beforeAll(async ({ request }) => { await ensureBackend(request) })

/** A save can wait on a cold dev-server compile or a busy backend: allow more than the default 5 s. */
const SAVED = { timeout: 20_000 }
const SELECT_ALL = 'ControlOrMeta+A'
// Go to the end of the text: macOS has no Cmd+End binding in Monaco or in a textarea; Cmd+Down is the Mac way.
const END = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End'

// ---------------------------------------------------------------------------------------------------- shared steps

async function signedIn(browser: Browser, actor: Actor): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await contextFor(browser, actor)
  const page = await ctx.newPage()
  return { ctx, page }
}

const editorRegion = (page: Page, filename: string) => page.getByRole('region', { name: `Editing ${filename}` })
const markdownBox = (page: Page, filename: string) => editorRegion(page, filename).getByRole('textbox')
const editButton = (page: Page) => page.getByRole('button', { name: 'Edit', exact: true })
const dialogWith = (page: Page, title: string) => page.getByRole('dialog').filter({ hasText: title })

/** Clicks Edit on the open document and waits for its editor. */
async function startEdit(page: Page, filename: string) {
  await editButton(page).click()
  await expect(editorRegion(page, filename)).toBeVisible()
}

/** Types at the end of the Markdown editor, as a person would. */
async function typeAtEnd(page: Page, filename: string, text: string) {
  const box = markdownBox(page, filename)
  await box.click()
  await page.keyboard.press(END)
  await page.keyboard.type(text)
}

async function expandGroups(panel: ReturnType<Page['getByRole']>) {
  await expect(panel.getByRole('status', { name: 'Loading history' })).toBeHidden()
  await expect(panel.locator('[data-version]').or(panel.getByRole('button', { name: /\d+ saves/ })).first()).toBeVisible()
  const groups = panel.getByRole('button', { name: /\d+ saves/, expanded: false })
  while ((await groups.count()) > 0) await groups.first().click()
}

const historyPanel = (page: Page) => page.getByRole('complementary', { name: 'Version history' })

async function openHistory(page: Page) {
  await page.locator('#wi-history-button').click()
  const panel = historyPanel(page)
  await expect(panel).toBeVisible()
  await expandGroups(panel)
  return panel
}

/** The answer to the next save (PUT) of a document: the one thing that says it landed. */
const saveResponse = (page: Page) => page.waitForResponse((r) => r.request().method() === 'PUT' && /\/documents\//.test(r.url()))

/** The Work Item's own title (the first h1; a document may have h1s of its own). */
const itemTitle = (page: Page) => page.getByRole('heading', { level: 1 }).first()
const parentLink = (page: Page, displayId: string) => page.getByRole('link', { name: new RegExp(`${displayId} The parent item`) })

const draftKeys = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('doc_draft_')))

// ---------------------------------------------------------------------------------------------------- TP-100

test.describe('TP-100 edit markdown (AC-P0-1.1)', () => {
  test('edit markdown: change a line, Save, and History lists a Web version by the user', async ({ browser, request }) => {
    const shot = shooter('TP-100')
    const owner = await newActor(request, 'editor')
    const ids = await seedWorkItem(request, owner, 'TP-100')
    const before = '# Test plan\n\nFirst line.\n\nSecond line.\n'
    await putDoc(request, owner, ids, 'test-plan.md', before, { client: 'cli/0.71.0' })
    const { page } = await signedIn(browser, owner)

    await openWorkItem(page, ids, '?doc=test-plan.md')
    await expect(page.getByRole('heading', { name: 'Test plan', level: 1 })).toBeVisible({ timeout: 30_000 })
    await shot(page, 'viewing')

    await startEdit(page, 'test-plan.md')
    await shot(page, 'editor-open')
    const after = '# Test plan\n\nFirst line.\n\nSecond line, corrected by the web editor.\n'
    await markdownBox(page, 'test-plan.md').fill(after)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editorRegion(page, 'test-plan.md')).toBeHidden(SAVED)
    await expect(page.getByText('Second line, corrected by the web editor.')).toBeVisible()
    await shot(page, 'saved')

    // The server: this exact text, a second version from the web by this user, still one document.
    const docs = await listDocs(request, owner, ids)
    expect(docs.map((d) => d.filename)).toEqual(['test-plan.md'])
    expect((await readDoc(request, owner, ids, docs[0].id)).content).toBe(after)
    const versions = await listVersions(request, owner, ids, 'test-plan.md')
    expect(versions.map((v) => v.number)).toEqual([2, 1])
    expect(versions[0]).toMatchObject({ source: 'web', author: { userId: owner.userId } })
    expect((await readVersion(request, owner, ids, 'test-plan.md', 1)).content).toBe(before)

    // The screen: History lists both versions and names the person.
    const panel = await openHistory(page)
    await expect(versionRow(panel, 2)).toContainText(owner.email)
    await expect(versionRow(panel, 2)).toContainText('Current')
    await expect(versionRow(panel, 1)).toBeVisible()
    await shot(page, 'history')
  })
})

// ---------------------------------------------------------------------------------------------------- TP-101

const PROBE_URL = (origin: string) => `${origin}/cond167-canary`

/** A page whose own script tries to reach the app's session and to send a request out, and reports what happened. */
const probeHtml = (origin: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Journey PRD</title></head>
<body>
<h1>Journey PRD</h1>
<p>Three taps.</p>
<div id="out">pending</div>
<script>
var r = {};
function t(k, f) { try { r[k] = String(f()) } catch (e) { r[k] = 'ERR:' + e.name } }
t('cookie', function () { return document.cookie })
t('localStorage', function () { return localStorage.getItem('access_token') })
t('sessionStorage', function () { return sessionStorage.length })
t('parentDocument', function () { return window.parent.document.title })
t('topLocation', function () { return top.location.href })
// sendBeacon only queues a request and says true whatever the policy; the test watches the network for it instead.
t('beacon', function () { return navigator.sendBeacon('${PROBE_URL(origin)}-beacon', 'x') ? 'QUEUED' : 'ERR:refused' })
t('xhr', function () { var x = new XMLHttpRequest(); x.open('GET', '${PROBE_URL(origin)}-xhr', false); x.send(); return 'SENT' })
fetch('${PROBE_URL(origin)}-fetch', { mode: 'no-cors' }).then(
  function () { r.fetch = 'SENT' }, function (e) { r.fetch = 'ERR:' + e.name }
).then(function () { document.getElementById('out').textContent = JSON.stringify(r) })
</script>
</body>
</html>`

/** Every probe the script ran was refused (a beacon only counts once the network shows nothing left), and the script did run. */
async function expectSandboxHolds(frame: ReturnType<Page['frameLocator']>, secrets: string[]) {
  const out = frame.locator('#out')
  await expect(out).not.toHaveText('pending', { timeout: 15_000 })
  const probes = JSON.parse((await out.textContent()) ?? '{}') as Record<string, string>
  expect(Object.keys(probes).sort()).toEqual(['beacon', 'cookie', 'fetch', 'localStorage', 'parentDocument', 'sessionStorage', 'topLocation', 'xhr'])
  for (const [name, value] of Object.entries(probes)) {
    expect(value, `${name} must be refused`).toMatch(name === 'beacon' ? /^(ERR:|QUEUED$)/ : /^ERR:/)
    for (const secret of secrets) expect(value).not.toContain(secret)
  }
}

test.describe('TP-101 HTML editor, preview, conflict and sandbox (AC-P0-1.2, AC-P0-2.1 to 2.4)', () => {
  test('html conflict: preview follows, an API save lands, Replace with mine keeps both, the preview sandbox holds', async ({ browser, request, baseURL }) => {
    const shot = shooter('TP-101')
    const owner = await newActor(request, 'editor')
    const ids = await seedWorkItem(request, owner, 'TP-101')
    const origin = new URL(baseURL ?? 'http://localhost:3000').origin
    const seed = probeHtml(origin)
    const v1 = await putDoc(request, owner, ids, 'prd.html', seed, { client: 'cli/0.71.0' })
    const { ctx, page } = await signedIn(browser, owner)

    // Canaries in the app's own session, and a watch on anything the frame sends out.
    await ctx.addCookies([{ name: 'cond167_canary', value: 'parent-secret', url: origin }])
    await page.addInitScript(() => { if (window === window.top) localStorage.setItem('cond167_canary', 'parent-secret') })
    const answered: string[] = []
    const blocked: string[] = []
    ctx.on('response', (res) => { if (res.url().includes('cond167-canary')) answered.push(res.url()) })
    ctx.on('requestfailed', (req) => { if (req.url().includes('cond167-canary')) blocked.push(`${req.url()} ${req.failure()?.errorText}`) })

    await openWorkItem(page, ids, '?doc=prd.html')
    await shot(page, 'viewing')
    await startEdit(page, 'prd.html')
    const editor = editorRegion(page, 'prd.html')
    await expect(editor.locator('.monaco-editor .view-line').first()).toBeVisible({ timeout: 30_000 })
    const preview = page.locator('iframe[title="HTML preview"]')
    await expect(preview).toBeVisible()
    expect(await preview.getAttribute('sandbox')).toBe('allow-scripts')
    const frame = page.frameLocator('iframe[title="HTML preview"]')
    await expect(frame.getByRole('heading', { name: 'Journey PRD' })).toBeVisible()
    await shot(page, 'editor-and-preview')

    // The session as the app holds it now: a frame that could reach the parent would read or change all of it.
    const parentBefore = await page.evaluate(() => ({
      cookie: document.cookie, token: localStorage.getItem('access_token'), canary: localStorage.getItem('cond167_canary'),
    }))
    expect(parentBefore.token).toBe(owner.token)
    expect(parentBefore.cookie).toContain('cond167_canary=parent-secret')
    await expectSandboxHolds(frame, [owner.token, 'parent-secret'])

    // Type at the end of the source; the preview follows within a second of the last keystroke.
    await editor.locator('.monaco-editor .view-lines').click()
    await page.keyboard.press(END)
    const typed = ' TYPED-IN-THE-EDITOR'
    // At a person's pace: Monaco drops keys that arrive less than about 10 ms apart (reported, not worked around).
    await page.keyboard.type(typed, { delay: 40 })
    await expect(frame.getByText('TYPED-IN-THE-EDITOR')).toBeVisible({ timeout: 3_000 })
    await expectSandboxHolds(frame, [owner.token, 'parent-secret'])
    const mine = seed + typed
    await shot(page, 'typed-preview-followed')

    // An agent saves meanwhile (as the CLI would, naming the version it read).
    const theirs = seed.replace('Three taps.', 'Two taps, said the agent.')
    const v2 = await putDoc(request, owner, ids, 'prd.html', theirs, { client: 'cli/0.71.0', baseContentHash: v1.contentHash })

    await page.getByRole('button', { name: 'Save', exact: true }).click()
    const conflict = dialogWith(page, 'This doc changed since you opened it')
    await expect(conflict).toBeVisible()
    await expect(conflict.getByRole('button', { name: 'Reload', exact: true })).toBeVisible()
    await shot(page, 'conflict-dialog')
    // Nothing was saved by the refused Save.
    expect((await readDoc(request, owner, ids, v1.id)).content).toBe(theirs)

    // An open dialog hides the page behind it from role queries, so wait for the save itself, then for the prompt to go.
    const replaced = saveResponse(page)
    await conflict.getByRole('button', { name: 'Replace with mine', exact: true }).click()
    expect((await replaced).status()).toBe(200)
    await expect(conflict).toBeHidden()
    await expect(editor).toBeHidden()
    await shot(page, 'replaced')

    // Server: the document is byte-equal to what was typed; the agent's save stays as version 2; mine is version 3.
    const final = await readDoc(request, owner, ids, v1.id)
    expect(final.content).toBe(mine)
    expect(final.contentHash).not.toBe(v2.contentHash)
    const versions = await listVersions(request, owner, ids, 'prd.html')
    expect(versions.map((v) => v.number)).toEqual([3, 2, 1])
    expect(versions[0].source).toBe('web')
    expect((await readVersion(request, owner, ids, 'prd.html', 2)).content).toBe(theirs)
    expect((await readVersion(request, owner, ids, 'prd.html', 1)).content).toBe(seed)
    expect((await listDocs(request, owner, ids)).map((d) => d.filename)).toEqual(['prd.html'])

    // The sandbox held in the whole run: no request out was ever answered (each one was stopped by the page's policy),
    // and the app's session is untouched.
    expect(answered).toEqual([])
    for (const b of blocked) expect(b).toMatch(/csp/i)
    const parentAfter = await page.evaluate(() => ({
      cookie: document.cookie, token: localStorage.getItem('access_token'), canary: localStorage.getItem('cond167_canary'),
    }))
    expect(parentAfter).toEqual(parentBefore)
  })
})

test.describe('HTML source editor keeps the letter F (AC-P0-2.1)', () => {
  test('html editor: typing the letter f or F types it and does not open Full view', async ({ browser, request }) => {
    const shot = shooter('TP-101')
    const owner = await newActor(request, 'editor')
    const ids = await seedWorkItem(request, owner, 'TP-101f')
    await putDoc(request, owner, ids, 'prd.html', '<!doctype html>\n<html><body>\n<p>Hi</p>\n</body></html>\n', { client: 'cli/0.71.0' })
    const { page } = await signedIn(browser, owner)
    await openWorkItem(page, ids, '?doc=prd.html')
    await startEdit(page, 'prd.html')
    const editor = editorRegion(page, 'prd.html')
    await expect(editor.locator('.monaco-editor .view-line').first()).toBeVisible({ timeout: 30_000 })
    await editor.locator('.monaco-editor .view-lines').click()
    await page.keyboard.press(END)
    await page.keyboard.type('Before and After, Fix Final', { delay: 40 })
    await shot(page, 'typed-an-f')
    // The text is in the editor, the editor still has focus, and the page did not switch to Full view.
    await expect(editor.locator('.monaco-editor .view-lines')).toContainText('Before and After, Fix Final')
    await expect(page.getByRole('button', { name: /Exit full view/ })).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.monaco-editor'))).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------------- TP-102

test.describe('TP-102 browser draft (AC-P0-3.1 to 3.4)', () => {
  test('draft: typed text survives a closed tab, restores, saves; sign-out removes it', async ({ browser, request }) => {
    const shot = shooter('TP-102')
    const owner = await newActor(request, 'editor')
    const ids = await seedWorkItem(request, owner, 'TP-102')
    const first = await putDoc(request, owner, ids, 'notes.md', '# Notes\n\nSaved text.\n', { client: 'cli/0.71.0' })
    const { ctx, page } = await signedIn(browser, owner)

    await openWorkItem(page, ids, '?doc=notes.md')
    await startEdit(page, 'notes.md')
    await typeAtEnd(page, 'notes.md', '\nTyped before the tab closed.')
    // The draft is written a moment after the last keystroke; wait for it in real storage, not for a timer.
    await expect.poll(() => draftKeys(page)).toHaveLength(1)
    await shot(page, 'typed')
    await page.close()

    // A new page in the same browser context: the draft comes from real storage.
    const reopened = await openInNewPage(ctx, ids, '?doc=notes.md')
    await startEdit(reopened, 'notes.md')
    const offer = reopened.getByRole('status').filter({ hasText: 'Restore unsaved changes' })
    await expect(offer).toBeVisible()
    await shot(reopened, 'draft-offer')
    await offer.getByRole('button', { name: 'Restore', exact: true }).click()
    const restored = '# Notes\n\nSaved text.\n\nTyped before the tab closed.'
    await expect(markdownBox(reopened, 'notes.md')).toHaveValue(restored)
    await reopened.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editorRegion(reopened, 'notes.md')).toBeHidden(SAVED)
    expect((await readDoc(request, owner, ids, first.id)).content).toBe(restored)
    expect((await listVersions(request, owner, ids, 'notes.md')).map((v) => v.number)).toEqual([2, 1])

    // A successful save removes the draft: nothing is offered next time.
    expect(await draftKeys(reopened)).toEqual([])
    await startEdit(reopened, 'notes.md')
    await expect(reopened.getByRole('status').filter({ hasText: 'Restore unsaved changes' })).toHaveCount(0)

    // Sign-out removes a draft that is still there.
    await typeAtEnd(reopened, 'notes.md', ' More text, not saved.')
    await expect.poll(() => draftKeys(reopened)).toHaveLength(1)
    await shot(reopened, 'unsaved-before-sign-out')
    await reopened.getByRole('button', { name: new RegExp(owner.email.slice(0, 12)) }).click()
    await reopened.getByRole('menuitem', { name: 'Sign out' }).click()
    await reopened.waitForURL(/\/login/)
    expect(await draftKeys(reopened)).toEqual([])
    await shot(reopened, 'signed-out')

    // Signing back in on the same browser offers nothing for that document.
    await reopened.locator('#email').fill(owner.email)
    await reopened.locator('#password').fill('conductor')
    await reopened.locator('button[type="submit"]').click()
    await reopened.waitForURL(/\/app\/projects/, { timeout: 30_000 })
    await openWorkItem(reopened, ids, '?doc=notes.md')
    await startEdit(reopened, 'notes.md')
    await expect(reopened.getByRole('status').filter({ hasText: 'Restore unsaved changes' })).toHaveCount(0)
    await expect(markdownBox(reopened, 'notes.md')).toHaveValue(restored)
  })
})

// ---------------------------------------------------------------------------------------------------- TP-103

test.describe('TP-103 document lifecycle (AC-P0-4.1, AC-P0-5.2, AC-P0-6.1, AC-P0-6.2)', () => {
  test('document lifecycle: new, rename, old link, delete, restore with versions and comments', async ({ browser, request }) => {
    const shot = shooter('TP-103')
    const owner = await newActor(request, 'editor')
    const ids = await seedWorkItem(request, owner, 'TP-103')
    const { page } = await signedIn(browser, owner)

    // A Work Item with no documents: the empty state offers New document and Upload.
    await openWorkItem(page, ids)
    await expect(page.getByText('No documents yet')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('Write a new document, or upload a .md or .html file.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Upload document' })).toBeVisible()
    await shot(page, 'empty-state')

    // New document: the name is checked, then notes.md opens in the editor and the empty state is gone.
    await page.getByRole('button', { name: 'New document' }).click()
    const dialog = dialogWith(page, 'New document')
    await dialog.getByLabel('Filename').fill('notes.txt')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Use a name ending in .md or .html')
    expect(await listDocs(request, owner, ids)).toEqual([])
    await dialog.getByLabel('Filename').fill('notes.md')
    await shot(page, 'new-document-dialog')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await expect(editorRegion(page, 'notes.md')).toBeVisible()
    await expect(page.getByText('No documents yet')).toHaveCount(0)
    await markdownBox(page, 'notes.md').fill('# Meeting\n\nAgenda item one.\n')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editorRegion(page, 'notes.md')).toBeHidden(SAVED)
    await expect(page.getByText('Agenda item one.')).toBeVisible()
    let docs = await listDocs(request, owner, ids)
    expect(docs.map((d) => d.filename)).toEqual(['notes.md'])
    const docId = docs[0].id
    await shot(page, 'created-and-saved')

    // A comment and a second document, so there is history, a thread and a tab to move to.
    const comment = await request.post(`${BACKEND}/api/v2/projects/${ids.projectId}/comments`, {
      data: { target: { workItemId: ids.issueId, documentId: docId }, content: 'Anchored thread', anchor: { exact: 'Agenda item one.' } },
      headers: authHeaders(owner.token),
    })
    expect(comment.ok(), await comment.text()).toBeTruthy()
    await putDoc(request, owner, ids, 'other.md', '# Other\n', { client: 'cli/0.71.0' })
    const versionsBefore = (await listVersions(request, owner, ids, 'notes.md')).length
    expect(versionsBefore).toBeGreaterThanOrEqual(1)

    // Rename from the tab menu: same document, same id; the old link still opens it.
    await openWorkItem(page, ids, '?doc=notes.md')
    await expect(page.getByText('Agenda item one.')).toBeVisible()
    await page.getByRole('button', { name: 'Actions for notes.md' }).click()
    await page.getByRole('menuitem', { name: 'Rename…' }).click()
    const rename = dialogWith(page, 'Rename document')
    await rename.getByLabel('Filename').fill('meeting-notes.md')
    await shot(page, 'rename-dialog')
    await rename.getByRole('button', { name: 'Rename', exact: true }).click()
    await expect(page.getByRole('tab', { name: /meeting-notes\.md/ })).toBeVisible()
    await expect(page.getByRole('tab', { name: /^notes\.md/ })).toHaveCount(0)
    docs = await listDocs(request, owner, ids)
    expect(docs.map((d) => d.filename).sort()).toEqual(['meeting-notes.md', 'other.md'])
    const renamed = docs.find((d) => d.filename === 'meeting-notes.md')!
    expect(renamed.id).toBe(docId)
    expect(renamed.pastFilenames).toContain('notes.md')
    expect((await listVersions(request, owner, ids, 'meeting-notes.md')).length).toBe(versionsBefore)

    await openWorkItem(page, ids, '?doc=notes.md')
    await expect(page.getByRole('tab', { name: /meeting-notes\.md/ })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByText('Agenda item one.')).toBeVisible()
    await shot(page, 'old-link-opens-renamed')

    // Delete: confirmed in the app, the tab is gone, the next tab opens, nothing else changed.
    await page.getByRole('button', { name: 'Actions for meeting-notes.md' }).click()
    await page.getByRole('menuitem', { name: 'Delete…' }).click()
    const confirm = dialogWith(page, 'Delete meeting-notes.md?')
    await expect(confirm).toContainText('moves to Trash')
    await shot(page, 'delete-confirmation')
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(page.getByRole('tab', { name: /meeting-notes\.md/ })).toHaveCount(0)
    await expect(page.getByRole('tab', { name: /other\.md/ })).toHaveAttribute('aria-selected', 'true')
    expect((await listDocs(request, owner, ids)).map((d) => d.filename)).toEqual(['other.md'])

    // Trash lists it with the Editor's name; restore it from there.
    await page.goto(`/app/projects/${ids.projectId}/trash`)
    const row = page.getByRole('row').filter({ hasText: 'meeting-notes.md' })
    await expect(row).toContainText(owner.name)
    await expect(row).toContainText('Work Item document')
    await shot(page, 'trash')
    await row.getByRole('button', { name: 'Restore', exact: true }).click()
    await expect(page.getByText('Trash is empty')).toBeVisible()

    // Back on the Work Item with its versions and its comment.
    docs = await listDocs(request, owner, ids)
    expect(docs.map((d) => d.filename).sort()).toEqual(['meeting-notes.md', 'other.md'])
    expect(docs.find((d) => d.filename === 'meeting-notes.md')!.id).toBe(docId)
    expect((await listVersions(request, owner, ids, 'meeting-notes.md')).length).toBe(versionsBefore)
    expect((await readDoc(request, owner, ids, docId)).content).toBe('# Meeting\n\nAgenda item one.\n')
    const threads = await (await request.get(`${BACKEND}/api/v2/projects/${ids.projectId}/comments?workItemId=${ids.issueId}`, { headers: authHeaders(owner.token) })).json() as unknown[]
    expect(threads).toHaveLength(1)
    await openWorkItem(page, ids, '?doc=meeting-notes.md')
    await expect(page.getByText('Agenda item one.')).toBeVisible()
    await expect(page.getByRole('button', { name: /Comments · 1/ })).toBeVisible()
    await shot(page, 'restored')
  })
})

// ---------------------------------------------------------------------------------------------------- TP-168

test.describe('TP-168 rename while editing (AC-P0-5.5)', () => {
  test('rename while editing: the Save lands on the renamed document, the new notes.md is untouched', async ({ browser, request }) => {
    const shot = shooter('TP-168')
    const owner = await newActor(request, 'owner')
    const editor = await newActor(request, 'editor')
    const ids = await seedWorkItem(request, owner, 'TP-168')
    await addMember(request, owner, ids.projectId, editor, ['CREATOR'])
    const original = await putDoc(request, owner, ids, 'notes.md', '# Log\n\nEntry one.\n', { client: 'cli/0.71.0' })
    const { page } = await signedIn(browser, editor)

    await openWorkItem(page, ids, '?doc=notes.md')
    await startEdit(page, 'notes.md')
    const mine = '# Log\n\nEntry one.\n\nEntry two, typed while the document was renamed.\n'
    await markdownBox(page, 'notes.md').fill(mine)
    await shot(page, 'editing')

    // Meanwhile the document is renamed and another document takes the old name.
    await renameViaApi(request, owner, ids, original.id, 'log.md')
    const fresh = await putDoc(request, owner, ids, 'notes.md', '# Brand new notes\n', { client: 'cli/0.71.0' })
    expect(fresh.id).not.toBe(original.id)

    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editorRegion(page, 'notes.md')).toBeHidden(SAVED)
    await shot(page, 'saved')

    const logDoc = await readDoc(request, owner, ids, original.id)
    expect(logDoc.filename).toBe('log.md')
    expect(logDoc.content).toBe(mine)
    const notes = await readDoc(request, owner, ids, fresh.id)
    expect(notes.filename).toBe('notes.md')
    expect(notes.content).toBe('# Brand new notes\n')
    expect(notes.contentHash).toBe(fresh.contentHash)
    expect((await listVersions(request, owner, ids, 'notes.md')).map((v) => v.number)).toEqual([1])
    // The renamed document's history: its seed version and the one Save, nothing lost and nothing added to notes.md.
    expect((await listVersions(request, owner, ids, 'log.md')).map((v) => v.number)).toEqual([2, 1])
    expect((await listDocs(request, owner, ids)).map((d) => d.filename).sort()).toEqual(['log.md', 'notes.md'])
  })
})

// ---------------------------------------------------------------------------------------------------- TP-104

/** The Work Item moves to Code Review, the one engineering status whose exit needs a review. */
async function moveToCodeReview(request: APIRequestContext, owner: Actor, ids: Ids) {
  for (const status of ['IN_REVIEW', 'READY_FOR_DEVELOPMENT', 'IN_PROGRESS', 'CODE_REVIEW']) {
    const res = await request.patch(`${BACKEND}/api/v2/projects/${ids.projectId}/work-items/${ids.issueId}`, {
      data: { status }, headers: authHeaders(owner.token),
    })
    expect(res.ok(), await res.text()).toBeTruthy()
  }
}

/** A reviewer's latest verdict on the Work Item, as the server states it (stale flag and changed documents included). */
async function reviewOf(request: APIRequestContext, owner: Actor, ids: Ids, reviewer: Actor) {
  const res = await request.get(`${BACKEND}/api/v2/projects/${ids.projectId}/work-items/${ids.issueId}/reviews`, { headers: authHeaders(owner.token) })
  expect(res.ok(), await res.text()).toBeTruthy()
  const reviews = await res.json() as Array<{ reviewerId: string; verdict: string; stale?: boolean; changedDocuments?: unknown[] }>
  return reviews.find((r) => r.reviewerId === reviewer.userId)
}

test.describe('TP-104 stale verdict (AC-P0-7.1 to 7.4)', () => {
  test('stale verdict: a later save flags the approval, the link compares, restoring the reviewed version clears it', async ({ browser, request }) => {
    const shot = shooter('TP-104')
    const owner = await newActor(request, 'owner')
    const reviewer = await newActor(request, 'reviewer')
    const second = await newActor(request, 'reviewer2')
    const ids = await seedWorkItem(request, owner, 'TP-104')
    await addMember(request, owner, ids.projectId, reviewer, ['REVIEWER'])
    await addMember(request, owner, ids.projectId, second, ['REVIEWER'])
    const reviewed = '<!doctype html><html><body><h1>PRD</h1><p>Reviewed text.</p></body></html>'
    const v1 = await putDoc(request, owner, ids, 'prd.html', reviewed, { client: 'cli/0.71.0' })
    for (const r of [reviewer, second]) {
      const a = await request.post(`${BACKEND}/api/v2/projects/${ids.projectId}/work-items/${ids.issueId}/reviewers`, {
        data: { userId: r.userId }, headers: authHeaders(owner.token),
      })
      expect(a.ok(), await a.text()).toBeTruthy()
    }
    await moveToCodeReview(request, owner, ids)
    const rev = await signedIn(browser, reviewer)
    const own = await signedIn(browser, owner)

    // The reviewer approves in the app.
    await openWorkItem(rev.page, ids, '?doc=prd.html')
    await rev.page.getByRole('button', { name: 'Start review' }).click()
    await rev.page.getByRole('region', { name: 'Review in progress' }).getByRole('button', { name: 'Approve' }).click()
    await expect(rev.page.getByTestId('reviewer-stale-flag')).toHaveCount(0)
    await expect.poll(async () => (await reviewOf(request, owner, ids, reviewer))?.verdict ?? null).toBe('APPROVED')
    await shot(rev.page, 'approved')

    // An agent changes the document afterwards.
    const changed = reviewed.replace('Reviewed text.', 'Changed text, after the approval.')
    await putDoc(request, owner, ids, 'prd.html', changed, { client: 'cli/0.71.0', baseContentHash: v1.contentHash })

    expect(await reviewOf(request, owner, ids, reviewer)).toMatchObject({
      stale: true, changedDocuments: [{ filename: 'prd.html', change: 'changed', fromVersion: 1, toVersion: 2 }],
    })
    await openWorkItem(rev.page, ids, '?doc=prd.html')
    const flag = rev.page.getByTestId('reviewer-stale-flag')
    await expect(flag).toContainText('Changed since you reviewed', { timeout: 30_000 })
    await expect(flag).toHaveCount(1)
    await shot(rev.page, 'flag')
    await flag.getByRole('link', { name: 'Compare prd.html, version 1 with version 2' }).click()
    await expect(rev.page).toHaveURL(/compare=1\.\.2/)
    await expect(rev.page.getByText('v1 → v2')).toBeVisible({ timeout: 20_000 })
    await shot(rev.page, 'compare')

    // The Editor restores the version the reviewer saw: the flag clears (it compares content, not version numbers).
    await openWorkItem(own.page, ids, '?doc=prd.html')
    const panel = await openHistory(own.page)
    await pickRowAction(panel, own.page, 1, 'Restore this version')
    await own.page.getByRole('button', { name: 'Restore', exact: true }).click()
    await expect(versionRow(panel, 3)).toBeVisible({ timeout: 15_000 })
    await expectViewing(own.page, 3)
    expect((await listVersions(request, owner, ids, 'prd.html')).map((v) => v.number)).toEqual([3, 2, 1])
    expect((await readVersion(request, owner, ids, 'prd.html', 3)).content).toBe(reviewed)

    expect(await reviewOf(request, owner, ids, reviewer)).toMatchObject({ verdict: 'APPROVED', stale: false })
    // Wait for the page's own read of the reviews, so an absent flag means "loaded and not stale", not "not loaded yet".
    const reviewsLoaded = rev.page.waitForResponse((r) => /\/work-items\/[^/]+\/reviews(\?|$)/.test(r.url()) && r.request().method() === 'GET' && r.ok(), { timeout: 30_000 })
    await openWorkItem(rev.page, ids, '?doc=prd.html')
    await reviewsLoaded
    await expect(rev.page.getByText('Reviewers', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(rev.page.getByTestId('reviewer-stale-flag')).toHaveCount(0)
    await shot(rev.page, 'flag-cleared')
  })
})

// ---------------------------------------------------------------------------------------------------- TP-181

const QUOTE = 'kickoff is on Monday'

/** The text the browser paints as a comment highlight (the CSS Custom Highlight API), joined across ranges. */
const highlightedText = (page: Page) => page.evaluate(() => {
  const registry = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights
  const out: string[] = []
  for (const name of ['conductor-comment', 'conductor-comment-active', 'conductor-comment-flash']) {
    for (const range of registry?.get(name) ?? []) out.push(range.toString())
  }
  return out
})

/** The comment threads on the Work Item, as the server states them. */
async function threadsOf(request: APIRequestContext, actor: Actor, ids: Ids) {
  const res = await request.get(`${BACKEND}/api/v2/projects/${ids.projectId}/comments?workItemId=${ids.issueId}&status=all`, { headers: authHeaders(actor.token) })
  expect(res.ok(), await res.text()).toBeTruthy()
  return await res.json() as Array<{
    id: string; content: string; quotedText?: string | null; anchorStatus?: string; outdated?: boolean
    resolvedAt?: string | null; documentName?: string | null; replies?: Array<{ content: string }>
  }>
}

test.describe('TP-181 comments survive editing and renaming (AC-P0-1.4, AC-P0-5.2)', () => {
  test('comments survive: a thread stays on its text through an edit and a rename, the old document link and the thread link both open it, and it resolves', async ({ browser, request }) => {
    const shot = shooter('TP-181')
    const owner = await newActor(request, 'editor')
    const ids = await seedWorkItem(request, owner, 'TP-181')
    const text = `# Notes\n\nFirst: the ${QUOTE}.\n\nSecond: budget stays flat.\n\nThird: ship before the holidays.\n`
    const doc = await putDoc(request, owner, ids, 'notes.md', text, { client: 'cli/0.71.0' })
    const { page } = await signedIn(browser, owner)

    // Comment on selected text.
    await openWorkItem(page, ids, '?doc=notes.md')
    await expect(page.getByText('Second: budget stays flat.')).toBeVisible({ timeout: 30_000 })
    await page.evaluate((quote) => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = (n.nodeValue ?? '').indexOf(quote)
        if (i < 0) continue
        const range = document.createRange()
        range.setStart(n, i)
        range.setEnd(n, i + quote.length)
        const sel = window.getSelection()!
        sel.removeAllRanges()
        sel.addRange(range)
        n.parentElement?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        return
      }
      throw new Error(`"${quote}" is not on the page`)
    }, QUOTE)
    await page.getByRole('button', { name: 'Comment on selection' }).click()
    await page.getByRole('textbox', { name: 'Comment text' }).fill('Is Monday still right?')
    await shot(page, 'composing')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect.poll(async () => (await threadsOf(request, owner, ids)).length).toBe(1)
    const thread = (await threadsOf(request, owner, ids))[0]
    expect(thread).toMatchObject({ content: 'Is Monday still right?', quotedText: QUOTE })

    // Reply, from the thread's own link (the comment list as the page shows it: a panel opened on that thread).
    await openWorkItem(page, ids, `?doc=notes.md&comment=${thread.id}`)
    await expect(page.getByText('Is Monday still right?')).toBeVisible({ timeout: 30_000 })
    await page.getByRole('textbox', { name: 'Reply' }).fill('Yes, confirmed with the team.')
    await page.keyboard.press('ControlOrMeta+Enter')
    await expect.poll(async () => (await threadsOf(request, owner, ids))[0].replies?.length ?? 0).toBe(1)
    await shot(page, 'replied')

    // Edit a different line and save.
    await openWorkItem(page, ids, '?doc=notes.md')
    await startEdit(page, 'notes.md')
    const edited = text.replace('budget stays flat', 'budget grows by ten percent')
    await markdownBox(page, 'notes.md').fill(edited)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(editorRegion(page, 'notes.md')).toBeHidden(SAVED)
    expect((await readDoc(request, owner, ids, doc.id)).content).toBe(edited)
    expect((await threadsOf(request, owner, ids))[0]).toMatchObject({ id: thread.id, quotedText: QUOTE, anchorStatus: 'ANCHORED', outdated: false })

    // Rename the document.
    await page.getByRole('button', { name: 'Actions for notes.md' }).click()
    await page.getByRole('menuitem', { name: 'Rename…' }).click()
    const rename = dialogWith(page, 'Rename document')
    await rename.getByLabel('Filename').fill('team-notes.md')
    await rename.getByRole('button', { name: 'Rename', exact: true }).click()
    await expect(page.getByRole('tab', { name: /team-notes\.md/ })).toBeVisible()
    expect((await readDoc(request, owner, ids, doc.id)).filename).toBe('team-notes.md')
    expect((await threadsOf(request, owner, ids))[0]).toMatchObject({ id: thread.id, quotedText: QUOTE, anchorStatus: 'ANCHORED', outdated: false })
    await shot(page, 'renamed')

    // The old document link still opens the renamed document (AC-P0-5.2), and the thread is still painted on its words.
    await openWorkItem(page, ids, '?doc=notes.md')
    await expect(page.getByRole('tab', { name: /team-notes\.md/ })).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 })
    await expect(page.getByText('Second: budget grows by ten percent.')).toBeVisible()
    await expect.poll(() => highlightedText(page)).toEqual([QUOTE])
    await shot(page, 'link-notes.md')

    // The thread's own link opens it, with its reply, and the highlight sits on the quoted words.
    await openWorkItem(page, ids, `?doc=team-notes.md&comment=${thread.id}`)
    await expect(page.getByRole('tab', { name: /team-notes\.md/ })).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 })
    await expect(page.getByText('Is Monday still right?')).toBeVisible()
    await expect(page.getByText('Yes, confirmed with the team.')).toBeVisible()
    await expect.poll(() => highlightedText(page)).toContain(QUOTE)
    expect((await highlightedText(page)).every((t) => t === QUOTE)).toBe(true)
    await expect(page).not.toHaveURL(/comment=/)
    await shot(page, 'link-team-notes.md')

    // Resolve it.
    await page.getByRole('button', { name: 'Resolve', exact: true }).click()
    await expect.poll(async () => (await threadsOf(request, owner, ids))[0].resolvedAt ?? null).not.toBeNull()
    await expect(page.locator(`[data-comment-id="${thread.id}"]`).getByText(/^Resolved/)).toBeVisible()
    await shot(page, 'resolved')
  })
})

// ---------------------------------------------------------------------------------------------------- TP-105

test.describe('TP-105 Work Item fields (AC-P0-8, AC-P0-9, AC-P0-10)', () => {
  test('item fields: title, parent set and cleared, markdown description all persist after reload', async ({ browser, request }) => {
    const shot = shooter('TP-105')
    const owner = await newActor(request, 'owner')
    const projectId = await createWorkspace(request, owner, 'TP-105')
    const ids = await createWorkItem(request, owner, projectId, 'Original title')
    const parent = await createWorkItem(request, owner, projectId, 'The parent item')
    const { page } = await signedIn(browser, owner)
    const get = async () => (await (await request.get(`${BACKEND}/api/v2/projects/${projectId}/work-items/${ids.issueId}`, { headers: authHeaders(owner.token) })).json()) as
      { title: string; parentWorkItemId: string | null; description?: string | null }

    await openWorkItem(page, ids)
    await expect(itemTitle(page)).toContainText('Original title', { timeout: 30_000 })

    // Title: click it, type, Enter.
    await itemTitle(page).getByRole('button').click()
    const title = page.getByRole('textbox', { name: 'Title' })
    await expect(title).toBeFocused()
    await shot(page, 'title-editing')
    await title.fill('A better title')
    await title.press('Enter')
    await expect(itemTitle(page)).toContainText('A better title')
    await expect.poll(async () => (await get()).title).toBe('A better title')

    // Parent: search by title, pick, then clear.
    const picker = page.getByRole('combobox', { name: 'Set parent' })
    await picker.click()
    await picker.fill('The parent')
    await page.getByRole('option', { name: /The parent item/ }).click()
    await expect(parentLink(page, parent.displayId)).toBeVisible()
    await expect.poll(async () => (await get()).parentWorkItemId).toBe(parent.issueId)
    await shot(page, 'parent-set')

    // Description: Markdown editor, saved, rendered.
    await page.getByRole('button', { name: 'Write the description' }).click()
    await expect(editorRegion(page, 'description').or(page.getByRole('region', { name: 'Editing description' }))).toBeVisible()
    const text = '## Why this matters\n\n- first point\n- second point\n'
    await page.getByRole('region', { name: 'Editing description' }).getByRole('textbox').fill(text)
    await shot(page, 'description-editing')
    await page.getByRole('region', { name: 'Editing description' }).getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Why this matters', level: 2 })).toBeVisible()
    await expect(page.getByRole('listitem').filter({ hasText: 'second point' })).toBeVisible()
    await expect.poll(async () => (await get()).description).toBe(text)

    // All three survive a reload.
    await page.reload()
    await expect(itemTitle(page)).toContainText('A better title', { timeout: 30_000 })
    await expect(parentLink(page, parent.displayId)).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Why this matters', level: 2 })).toBeVisible()
    await shot(page, 'after-reload')

    // Clear the parent; it stays cleared after another reload.
    await page.getByRole('button', { name: 'Clear parent' }).click()
    await expect.poll(async () => (await get()).parentWorkItemId).toBeNull()
    await page.reload()
    await expect(itemTitle(page)).toContainText('A better title', { timeout: 30_000 })
    await expect(parentLink(page, parent.displayId)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Clear parent' })).toHaveCount(0)
    const final = await get()
    expect(final).toMatchObject({ title: 'A better title', parentWorkItemId: null, description: text })
  })
})

// ---------------------------------------------------------------------------------------------------- TP-106

test.describe('TP-106 Reviewer-only member is read-only (AC-P0-1.3, AC-P0-6.3, AC-P0-8.3, AC-P0-10.3)', () => {
  test('reviewer read-only: no editing controls anywhere, and the API refuses the same actions', async ({ browser, request }) => {
    const shot = shooter('TP-106')
    const owner = await newActor(request, 'owner')
    const reviewer = await newActor(request, 'reviewer')
    const projectId = await createWorkspace(request, owner, 'TP-106')
    const ids = await createWorkItem(request, owner, projectId, 'Read only item')
    const empty = await createWorkItem(request, owner, projectId, 'Item without documents')
    const parent = await createWorkItem(request, owner, projectId, 'Some parent')
    await addMember(request, owner, projectId, reviewer, ['REVIEWER'])
    const prd = await putDoc(request, owner, ids, 'prd.md', '# Read only\n\nOriginal text.\n', { client: 'cli/0.71.0' })
    const html = await putDoc(request, owner, ids, 'prd.html', '<h1>Original</h1>', { client: 'cli/0.71.0' })
    // Real targets for the writes the Reviewer will try: a second version, and a document in the Trash.
    const prd2 = await putDoc(request, owner, ids, 'prd.md', '# Read only\n\nOriginal text.\n\nSecond version.\n', { client: 'cli/0.71.0', baseContentHash: prd.contentHash })
    const trashed = await putDoc(request, owner, ids, 'trashed.md', '# Trashed\n', { client: 'cli/0.71.0' })
    const del = await request.delete(`${BACKEND}/api/v2/projects/${projectId}/work-items/${ids.issueId}/documents/${trashed.id}`, { headers: authHeaders(owner.token) })
    expect(del.ok(), await del.text()).toBeTruthy()
    const versionsBefore = (await listVersions(request, owner, ids, 'prd.md')).map((v) => `${v.number}:${v.name ?? ''}`)
    const trashUrl = `${BACKEND}/api/v1/projects/${projectId}/trash`
    const trashBefore = await (await request.get(trashUrl, { headers: authHeaders(owner.token) })).json() as { items?: { kind: string; id: string }[] } | { kind: string; id: string }[]
    const trashItems = Array.isArray(trashBefore) ? trashBefore : trashBefore.items ?? []
    const trashedEntry = trashItems.find((t) => t.kind === 'work_item_document')
    expect(trashedEntry, 'the deleted document should be in the Trash').toBeTruthy()
    const { page } = await signedIn(browser, reviewer)

    const noEditingControls = async () => {
      await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0)
      await expect(page.getByRole('button', { name: /New document/ })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Upload document' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: /^Actions for / })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Write the description' })).toHaveCount(0)
      await expect(page.getByRole('combobox', { name: 'Set parent' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Clear parent' })).toHaveCount(0)
      await expect(itemTitle(page).getByRole('button')).toHaveCount(0)
      await expect(page.getByText('Click to edit the title')).toHaveCount(0)
      await expect(page.getByRole('menuitem', { name: /Rename|Delete/ })).toHaveCount(0)
    }

    for (const query of ['?doc=prd.md', '?doc=prd.html', '?doc=prd.md&edit=1']) {
      await openWorkItem(page, ids, query)
      await expect(itemTitle(page)).toContainText('Read only item', { timeout: 30_000 })
      await expect(page.getByRole('tab', { name: /prd\.md/ })).toBeVisible()
      await expect(page.getByRole('tab', { name: /prd\.html/ })).toBeVisible()
      // The open document has rendered, so the page is done loading before the absences below count for anything.
      if (query.includes('prd.md')) await expect(page.getByText('Original text.')).toBeVisible()
      await noEditingControls()
      await expect(page.getByRole('region', { name: /^Editing / })).toHaveCount(0)
      await shot(page, `document-${query.replace(/[^a-z0-9]+/gi, '-')}`)
    }
    await openWorkItem(page, empty)
    await expect(page.getByText('No documents yet')).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText('Documents added to this Work Item will show up here.')).toBeVisible()
    await noEditingControls()
    await shot(page, 'empty-state')

    // The API says the same: every write the controls would make is refused, and nothing changed.
    const base = `${BACKEND}/api/v2/projects/${projectId}/work-items`
    const h = authHeaders(reviewer.token, { 'X-Conductor-Client': 'web' })
    const refusals = [
      await request.put(`${base}/${ids.issueId}/documents/prd.md`, { headers: h, data: { content: 'x', contentType: 'text/markdown', baseContentHash: prd.contentHash } }),
      await request.put(`${base}/${ids.issueId}/documents/brand-new.md`, { headers: h, data: { content: 'x', contentType: 'text/markdown' } }),
      await request.post(`${base}/${ids.issueId}/documents`, { headers: h, data: { filename: 'created.md', content: 'x', contentType: 'text/markdown' } }),
      await request.post(`${base}/${ids.issueId}/documents/${prd.id}/rename`, { headers: h, data: { filename: 'renamed.md' } }),
      await request.delete(`${base}/${ids.issueId}/documents/${html.id}`, { headers: h }),
      await request.patch(`${base}/${ids.issueId}`, { headers: h, data: { title: 'Hijacked' } }),
      await request.patch(`${base}/${ids.issueId}`, { headers: h, data: { parentWorkItemId: parent.issueId } }),
      await request.patch(`${base}/${ids.issueId}`, { headers: h, data: { description: 'Hijacked' } }),
      await request.post(`${trashUrl}/work_item_document/${trashedEntry!.id}/restore`, { headers: h }),
      await request.post(`${base}/${ids.issueId}/documents/prd.md/versions/1/restore`, { headers: h, data: { baseContentHash: prd2.contentHash } }),
      await request.put(`${base}/${ids.issueId}/documents/prd.md/versions/1/name`, { headers: h, data: { name: 'Hijacked name' } }),
      await request.patch(`${base}/${ids.issueId}/documents/prd.md`, { headers: h, data: { baseContentHash: prd2.contentHash, edits: [{ oldText: 'Second version.', newText: 'Hijacked.' }] } }),
    ]
    expect(refusals.map((r) => r.status())).toEqual(Array(12).fill(403))

    const docs = await listDocs(request, owner, ids)
    expect(docs.map((d) => d.filename).sort()).toEqual(['prd.html', 'prd.md'])
    expect(docs.find((d) => d.id === prd.id)).toMatchObject({ filename: 'prd.md', contentHash: prd2.contentHash })
    expect((await readDoc(request, owner, ids, prd.id)).content).toBe('# Read only\n\nOriginal text.\n\nSecond version.\n')
    expect((await listVersions(request, owner, ids, 'prd.md')).map((v) => `${v.number}:${v.name ?? ''}`)).toEqual(versionsBefore)
    const trashAfter = await (await request.get(trashUrl, { headers: authHeaders(owner.token) })).json() as { items?: { id: string }[] } | { id: string }[]
    expect((Array.isArray(trashAfter) ? trashAfter : trashAfter.items ?? []).map((t) => t.id)).toEqual(trashItems.map((t) => t.id))
    const item = await (await request.get(`${base}/${ids.issueId}`, { headers: authHeaders(owner.token) })).json() as { title: string; parentWorkItemId: string | null; description?: string | null }
    expect(item).toMatchObject({ title: 'Read only item', parentWorkItemId: null })
    expect(item.description ?? null).toBeNull()
  })
})

// ---------------------------------------------------------------------------------------------------- TP-153

/** Presses Tab until the focused element matches, so a test can reach a control with the keyboard alone. */
async function tabTo(page: Page, describe: string, matches: () => Promise<boolean>, limit = 80) {
  for (let i = 0; i < limit; i++) {
    if (await matches()) return
    await page.keyboard.press('Tab')
  }
  throw new Error(`Tab never reached ${describe} in ${limit} presses`)
}

const focusedName = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null
  if (!el) return ''
  return el.getAttribute('aria-label') || (el.textContent ?? '').trim() || el.getAttribute('title') || el.tagName
})

test.describe('TP-153 keyboard only (AC-P0-1.1, AC-P0-1.2, AC-P0-5.2)', () => {
  test('keyboard only: open, Edit, Save, conflict with Replace with mine, rename from the tab menu', async ({ browser, request }) => {
    const shot = shooter('TP-153')
    const owner = await newActor(request, 'editor')
    const ids = await seedWorkItem(request, owner, 'TP-153')
    const first = await putDoc(request, owner, ids, 'notes.md', '# Notes\n\nOriginal line.\n', { client: 'cli/0.71.0' })
    const { page } = await signedIn(browser, owner)
    const focusIs = (name: string | RegExp) => expect.poll(() => focusedName(page)).toMatch(typeof name === 'string' ? new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) : name)

    // Opening the page is a URL, not a mouse event.
    await openWorkItem(page, ids, '?doc=notes.md')
    await expect(page.getByText('Original line.')).toBeVisible({ timeout: 30_000 })

    // Step 1: Tab to Edit, Enter. Focus lands in the editor.
    await tabTo(page, 'Edit', async () => (await focusedName(page)) === 'Edit')
    await focusIs('Edit')
    await shot(page, 'focus-on-edit')
    await page.keyboard.press('Enter')
    await expect(editorRegion(page, 'notes.md')).toBeVisible()
    await shot(page, 'editor-open')

    // Step 2: change a line with the keyboard, move to Save, press it.
    const textarea = markdownBox(page, 'notes.md')
    await tabTo(page, 'the Markdown textbox', () => textarea.evaluate((el) => el === document.activeElement))
    await expect(textarea).toBeFocused()
    await page.keyboard.press(END)
    const mine = '# Notes\n\nOriginal line.\n\nAdded with the keyboard.'
    await page.keyboard.type('\nAdded with the keyboard.')
    await expect(textarea).toHaveValue(mine)
    await tabTo(page, 'Save', async () => (await focusedName(page)) === 'Save')
    await focusIs('Save')
    await shot(page, 'focus-on-save')
    await page.keyboard.press('Enter')
    await expect(editorRegion(page, 'notes.md')).toBeHidden(SAVED)
    expect((await readDoc(request, owner, ids, first.id)).content).toBe(mine)
    // Focus does not fall to the page body: it returns to where editing started.
    await focusIs('Edit')
    await shot(page, 'saved-focus-back')

    // Step 3: a conflict. Edit again, an agent saves, Save, choose Replace with mine with the keyboard.
    await page.keyboard.press('Enter')
    await expect(editorRegion(page, 'notes.md')).toBeVisible()
    await tabTo(page, 'the Markdown textbox', () => textarea.evaluate((el) => el === document.activeElement))
    await page.keyboard.press(END)
    const mine2 = `${mine}\nSecond keyboard edit.`
    await page.keyboard.type('\nSecond keyboard edit.')
    const current = await readDoc(request, owner, ids, first.id)
    const theirs = '# Notes\n\nAn agent rewrote this.\n'
    await putDoc(request, owner, ids, 'notes.md', theirs, { client: 'cli/0.71.0', baseContentHash: current.contentHash })
    await tabTo(page, 'Save', async () => (await focusedName(page)) === 'Save')
    await page.keyboard.press('Enter')
    const conflict = dialogWith(page, 'This doc changed since you opened it')
    await expect(conflict).toBeVisible()
    await shot(page, 'conflict-dialog')
    // Focus is inside the dialog, on one of its choices.
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true)
    await tabTo(page, 'Replace with mine', async () => (await focusedName(page)) === 'Replace with mine', 6)
    await shot(page, 'focus-on-replace')
    await page.keyboard.press('Enter')
    await expect(conflict).toBeHidden()
    await expect(editorRegion(page, 'notes.md')).toBeHidden(SAVED)
    expect((await readDoc(request, owner, ids, first.id)).content).toBe(mine2)
    // v1 seeded, v2 first keyboard save, v3 the agent's, v4 mine over it.
    expect((await listVersions(request, owner, ids, 'notes.md')).map((v) => v.number)).toEqual([4, 3, 2, 1])

    // Step 4: rename from the tab menu: Tab to the tab's actions, Enter, Enter on Rename, type, Enter.
    await tabTo(page, 'Actions for notes.md', async () => (await focusedName(page)) === 'Actions for notes.md')
    await shot(page, 'focus-on-tab-menu')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menu')).toBeVisible()
    // The menu opens on its first item; ArrowDown would move to Delete…, so Enter chooses Rename…
    await expect(page.getByRole('menuitem', { name: 'Rename…' })).toBeFocused()
    await shot(page, 'tab-menu-open')
    await page.keyboard.press('Enter')
    const rename = dialogWith(page, 'Rename document')
    await expect(rename).toBeVisible()
    // A dialog takes focus when it opens: the field is ready to type in (and Tab stays inside the dialog).
    await expect(rename.getByLabel('Filename'), 'focus moves into the Rename dialog when it opens').toBeFocused()
    await shot(page, 'rename-dialog')
    await page.keyboard.press(SELECT_ALL)
    await page.keyboard.type('keyboard-notes.md')
    await page.keyboard.press('Enter')
    await expect(rename).toBeHidden()
    await expect(page.getByRole('tab', { name: /keyboard-notes\.md/ })).toBeVisible()
    expect((await readDoc(request, owner, ids, first.id)).filename).toBe('keyboard-notes.md')
    // Focus returns to the tab menu trigger that opened the dialog (now named for the new file).
    await expect(page.getByRole('button', { name: 'Actions for keyboard-notes.md' })).toBeFocused()
    await shot(page, 'renamed')
  })
})

