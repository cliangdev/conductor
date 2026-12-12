import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { setActiveProjectInStorage } from './helpers'
import { expectViewing, goBack, pickRowAction, versionRow, viewVersion } from './history-ui'

/**
 * COND-138 journeys over a live stack: Work Item document history (TP-200) and the sandbox that keeps an old
 * version's scripts away from the app (TP-27, AC-P0-5.6).
 *
 * Like the other specs it logs in through `auth.setup.ts` and builds its own data through the API. TP-200's "saved
 * three times by MCP" step drives the BUILT MCP server (`cd conductor-tools && npm run build`) through
 * `conductor-tools/scripts/journey-document-versions.mjs seed`, under a throwaway HOME, so it only runs when
 * JOURNEY_MCP=1. Set PW_BACKEND when the backend is not on :8080 (docker compose maps it to :8090).
 */
const BACKEND = process.env.PW_BACKEND ?? 'http://localhost:8080'
const TOOLS = path.resolve(__dirname, '../../../conductor-tools')

const authHeaders = (token: string, extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extra,
})

async function token(page: Page): Promise<string> {
  await page.goto('/app/projects')
  await page.waitForURL(/\/app\/projects/, { timeout: 15000 })
  const t = await page.evaluate(() => localStorage.getItem('access_token') ?? '')
  expect(t).toBeTruthy()
  return t
}

async function createWorkItem(request: APIRequestContext, t: string, label: string) {
  const project = await (
    await request.post(`${BACKEND}/api/v1/projects`, {
      data: { name: `${label} ${Date.now()}`, description: 'COND-138 journey' }, headers: authHeaders(t),
    })
  ).json()
  const res = await request.post(`${BACKEND}/api/v2/projects/${project.id}/work-items`, {
    data: { workflow: 'ENGINEERING', type: 'PRD', title: `${label} PRD` }, headers: authHeaders(t),
  })
  expect(res.ok(), await res.text()).toBeTruthy()
  const issue = await res.json()
  return { projectId: project.id as string, issueId: issue.id as string, displayId: issue.displayId as string }
}

/** Saves a document the way the web app does (bearer token, `web` client, base hash on every overwrite). */
async function saveAsWeb(
  request: APIRequestContext, t: string, ids: { projectId: string; issueId: string },
  filename: string, content: string, contentType: string, baseContentHash?: string,
) {
  const res = await request.put(
    `${BACKEND}/api/v2/projects/${ids.projectId}/work-items/${ids.issueId}/documents/${filename}`,
    { data: { content, contentType, baseContentHash }, headers: authHeaders(t, { 'X-Conductor-Client': 'web' }) },
  )
  expect(res.ok(), await res.text()).toBeTruthy()
  return (await res.json()) as { id: string; contentHash: string }
}

async function openDocument(page: Page, ids: { projectId: string; issueId: string; displayId: string }, filename: string, query = '') {
  await setActiveProjectInStorage(page, ids.projectId)
  await page.goto(`/app/projects/${ids.projectId}/engineering/issues/${ids.displayId}?doc=${filename}${query}`)
}

/** Saves by one author within ten minutes fold into one collapsed group; open every group so each version has its buttons. */
async function expandGroups(panel: Locator) {
  await expect(panel.getByRole('status', { name: 'Loading history' })).toBeHidden()
  await expect(panel.locator('[data-version]').or(panel.getByRole('button', { name: /\d+ saves/ })).first()).toBeVisible()
  const groups = panel.getByRole('button', { name: /\d+ saves/, expanded: false })
  while ((await groups.count()) > 0) await groups.first().click()
}

test.describe('TP-200 document history journey', () => {
  test.skip(process.env.JOURNEY_MCP !== '1', 'needs the built MCP server (JOURNEY_MCP=1)')
  test.use({ viewport: { width: 1440, height: 900 } })

  test('view, compare (source and rendered), name, restore; comments stay anchored', async ({ page, request }) => {
    test.setTimeout(180_000)
    const t = await token(page)

    // Versions 1-3: saved by MCP (built server, throwaway HOME), as the playwright user.
    const out = path.join(mkdtempSync(path.join(os.tmpdir(), 'cond138-seed-')), 'seed.json')
    execFileSync('node', [path.join(TOOLS, 'scripts/journey-document-versions.mjs'), 'seed', out], {
      env: {
        ...process.env,
        BACKEND, JOURNEY_EMAIL: 'playwright@example.com',
        JOURNEY_HOME: mkdtempSync(path.join(os.tmpdir(), 'cond138-home-')),
      },
      stdio: 'inherit',
    })
    const ids = JSON.parse(readFileSync(out, 'utf8')) as { projectId: string; issueId: string; displayId: string }

    // Version 4: saved by the web, with a new first paragraph so every later offset shifts.
    const current = await (
      await request.get(`${BACKEND}/api/v2/projects/${ids.projectId}/work-items/${ids.issueId}/documents/by-filename/prd.md`, { headers: authHeaders(t) })
    ).json() as { id: string; contentHash: string; content?: string }
    expect(current.id).toBeTruthy()
    const body = await (
      await request.get(`${BACKEND}/api/v2/projects/${ids.projectId}/work-items/${ids.issueId}/documents/prd.md/versions/3`, { headers: authHeaders(t) })
    ).json() as { content: string }
    await saveAsWeb(request, t, ids, 'prd.md', `Added by the web editor.\n\n${body.content}`, 'text/markdown', current.contentHash)

    // A comment on words that exist in every version.
    const commentRes = await request.post(`${BACKEND}/api/v2/projects/${ids.projectId}/comments`, {
      data: { target: { workItemId: ids.issueId, documentId: current.id }, content: 'Anchored thread', anchor: { exact: 'Ship onboarding in' } },
      headers: authHeaders(t),
    })
    expect(commentRes.ok(), await commentRes.text()).toBeTruthy()

    await openDocument(page, ids, 'prd.md')
    await expect(page.getByRole('heading', { name: 'Plan', level: 1 })).toBeVisible({ timeout: 15000 })
    await expect(page.getByText('three minutes')).toBeVisible()

    // History lists the four versions, newest first; v4 is current.
    await page.locator('#wi-history-button').click()
    const panel = page.getByRole('complementary', { name: 'Version history' })
    await expect(panel).toBeVisible()
    await expandGroups(panel)
    for (const n of [1, 2, 3, 4]) await expect(versionRow(panel, n)).toBeVisible()
    await expect(panel.getByText('Current')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('tp200-1-history.png') })

    // View v1 by clicking its row: the header names it, the old text shows, a shareable link; the current document is untouched.
    await viewVersion(panel, 1)
    await expectViewing(page, 1)
    await expect(page.getByText('five minutes')).toBeVisible()
    await expect(page).toHaveURL(/version=1/)
    await page.screenshot({ path: test.info().outputPath('tp200-2-view-v1.png') })
    await goBack(page, 'history')
    await expect(panel).toBeHidden()
    await expect(page.getByText('three minutes')).toBeVisible()
    await page.locator('#wi-history-button').click()
    await expect(panel).toBeVisible()
    await expandGroups(panel)

    // Compare v1 with current from the row's ⋮ menu: source diff, then rendered side by side.
    await pickRowAction(panel, page, 1, 'Compare with current')
    await expect(page.getByRole('heading', { level: 2, name: 'Comparing v1 → v4' })).toBeVisible()
    await expect(page).toHaveURL(/compare=1\.\.4/)
    await expect(page.locator('.monaco-diff-editor')).toBeVisible({ timeout: 30000 })
    await expect(page.getByLabel('Lines changed')).toContainText(/\+\d+/)
    await page.screenshot({ path: test.info().outputPath('tp200-3-compare-source.png') })
    await page.getByRole('button', { name: 'Rendered', exact: true }).click()
    const rendered = page.getByTestId('rendered-compare')
    await expect(rendered).toBeVisible()
    await expect(rendered).toContainText('five minutes')
    await expect(rendered).toContainText('three minutes')
    await expect(page).toHaveURL(/view=rendered/)
    await page.screenshot({ path: test.info().outputPath('tp200-4-compare-rendered.png') })
    // Back from a compare returns to the version that was on screen before it: the current one, v4.
    await goBack(page, 'compare')
    await expectViewing(page, 4)

    // Name v1.
    await pickRowAction(panel, page, 1, 'Name version')
    await page.getByLabel('Name', { exact: true }).fill('First draft')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(panel.getByText('First draft')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('tp200-5-named.png') })

    // Restore v1: a new version 5, now current, text back to v1, nothing deleted.
    await pickRowAction(panel, page, 1, 'Restore this version')
    await expect(page.getByText('It becomes version 5.')).toBeVisible()
    await page.getByRole('button', { name: 'Restore', exact: true }).click()
    await expandGroups(panel)
    await expect(versionRow(panel, 5)).toBeVisible({ timeout: 15000 })
    await expect(versionRow(panel, 5).getByText('Current')).toBeVisible()
    await expectViewing(page, 5) // history stays open after a restore and shows the new current version
    await expect(panel.getByText('Restored from version 1')).toBeVisible()
    for (const n of [1, 2, 3, 4]) await expect(versionRow(panel, n)).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('tp200-6-restored.png') })

    // Comments re-anchored: the thread is still on its words after the text moved.
    await goBack(page, 'history')
    await expect(panel).toBeHidden()
    await expect(page.getByText('five minutes')).toBeVisible({ timeout: 15000 })
    await expect(page.getByText('three minutes')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Comments · 1/ })).toBeVisible()
    await page.getByRole('button', { name: /Comments · 1/ }).click()
    await expect(page.getByText('Anchored thread')).toBeVisible({ timeout: 10000 })
    const threads = await (
      await request.get(`${BACKEND}/api/v2/projects/${ids.projectId}/comments?workItemId=${ids.issueId}`, { headers: authHeaders(t) })
    ).json()
    expect(threads).toHaveLength(1)
    expect(threads[0]).toMatchObject({ anchorStatus: 'ANCHORED', outdated: false, status: 'OPEN', quotedText: 'Ship onboarding in' })
    // The stored context is the restored text's (five minutes), not version 4's or 3's.
    expect(threads[0].anchor.suffix).toContain('five minutes')
    await page.screenshot({ path: test.info().outputPath('tp200-7-comments.png') })
  })
})

test.describe('TP-27 old HTML in compare cannot reach the app (AC-P0-5.6)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  const PROBE = (label: string) => `<!doctype html><html><body><h1>${label}</h1><div id="out">pending</div><script>
var r = {};
try { r.cookie = document.cookie } catch (e) { r.cookie = 'ERR:' + e.name }
try { r.localStorage = String(localStorage.getItem('access_token')) } catch (e) { r.localStorage = 'ERR:' + e.name }
try { r.sessionStorage = String(sessionStorage.length) } catch (e) { r.sessionStorage = 'ERR:' + e.name }
try { r.parentDocument = String(window.parent.document.title) } catch (e) { r.parentDocument = 'ERR:' + e.name }
try { r.topLocation = String(top.location.href) } catch (e) { r.topLocation = 'ERR:' + e.name }
document.getElementById('out').textContent = JSON.stringify(r)
</script></body></html>`

  test('scripts in both compared versions get nothing; the session is unchanged', async ({ page, request, context, baseURL }) => {
    const t = await token(page)
    const ids = await createWorkItem(request, t, 'TP-27')

    // Canaries planted before the page loads, so a frame that could reach the parent would have seen them.
    await context.addCookies([{ name: 'cond138_canary', value: 'parent-secret', url: baseURL! }])
    await page.addInitScript(() => {
      if (window === window.top) localStorage.setItem('cond138_canary', 'parent-secret')
    })
    const first = await saveAsWeb(request, t, ids, 'prd.html', PROBE('Version one'), 'text/html')
    await saveAsWeb(request, t, ids, 'prd.html', PROBE('Version two'), 'text/html', first.contentHash)

    await openDocument(page, ids, 'prd.html', '&compare=1..2&view=rendered')
    await expect(page.getByRole('heading', { level: 2, name: 'Comparing v1 → v2' })).toBeVisible({ timeout: 20000 })
    const rendered = page.getByTestId('rendered-compare')
    await expect(rendered).toBeVisible()

    // What the parent holds now; a same-origin frame could read or change all of it.
    const before = await page.evaluate(() => ({
      cookie: document.cookie, token: localStorage.getItem('access_token'), canary: localStorage.getItem('cond138_canary'),
    }))
    expect(before.token).toBe(t)
    expect(before.cookie).toContain('cond138_canary=parent-secret')
    expect(before.canary).toBe('parent-secret')

    const frames = rendered.locator('iframe')
    await expect(frames).toHaveCount(2)
    for (let i = 0; i < 2; i++) {
      const sandbox = await frames.nth(i).getAttribute('sandbox')
      expect(sandbox).not.toBeNull()
      expect(sandbox).not.toContain('allow-same-origin')
    }

    for (let i = 0; i < 2; i++) {
      const out = page.frameLocator('[data-testid=rendered-compare] iframe').nth(i).locator('#out')
      // The script ran (otherwise this test would prove nothing) and every probe was refused or empty.
      await expect(out).not.toHaveText('pending', { timeout: 15000 })
      const probes = JSON.parse((await out.textContent()) ?? '{}') as Record<string, string>
      expect(Object.keys(probes).sort()).toEqual(['cookie', 'localStorage', 'parentDocument', 'sessionStorage', 'topLocation'])
      for (const [name, value] of Object.entries(probes)) {
        expect(value, `${name} in frame ${i}`).toMatch(/^ERR:/)
        expect(value).not.toContain(t)
        expect(value).not.toContain('parent-secret')
      }
    }

    const after = await page.evaluate(() => ({
      cookie: document.cookie, token: localStorage.getItem('access_token'), canary: localStorage.getItem('cond138_canary'),
    }))
    expect(after).toEqual(before)
    await page.screenshot({ path: test.info().outputPath('tp27-rendered-compare.png') })
  })
})
