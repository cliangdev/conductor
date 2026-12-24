import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { assertLocalUrl } from './local-host'
import { expect, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test'

/**
 * Helpers for the COND-167 journeys (document-editing.spec.ts) on a live stack. Every test builds its own people,
 * Workspace and Work Item through the API and drives the page as one of them in its own browser context, so no test
 * shares data or a session with another. Set PW_BACKEND when the backend is not on :8080 (compose maps it to :8090).
 */
/**
 * The backend the journeys call. PW_BACKEND wins; otherwise it defaults to :8080 and `ensureBackend` (called from a
 * beforeAll) moves it to :8090 (the compose mapping) when only that one answers. It is a live binding, so importers
 * read the resolved value at call time.
 */
export let BACKEND = assertLocalUrl('PW_BACKEND', process.env.PW_BACKEND ?? process.env.PW_BACKEND_URL ?? 'http://localhost:8080')

/** Finds a healthy backend, or fails at once naming what was tried and how to set one. */
export async function ensureBackend(request: APIRequestContext): Promise<string> {
  const candidates = process.env.PW_BACKEND ? [process.env.PW_BACKEND] : ['http://localhost:8080', 'http://localhost:8090']
  candidates.forEach((url) => assertLocalUrl('PW_BACKEND', url))
  for (const url of candidates) {
    const ok = await request.get(`${url}/api/v1/health`, { timeout: 3000 }).then((r) => r.ok(), () => false)
    if (ok) {
      BACKEND = url
      return url
    }
  }
  throw new Error(`No backend answered /api/v1/health at ${candidates.join(' or ')}. Start the stack (make dev) or set PW_BACKEND to its URL.`)
}
const FRONTEND_ORIGIN = assertLocalUrl('PW_BASE_URL', process.env.PW_BASE_URL ?? 'http://localhost:3000')

/** Where evidence screenshots go: under test-results/, which git ignores. */
export const EVIDENCE_DIR = process.env.PW_EVIDENCE_DIR ?? path.resolve(__dirname, '../../test-results/evidence')

export const authHeaders = (token: string, extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...extra,
})

export interface Actor { email: string; token: string; userId: string; name: string }

let counter = 0
/** An email nobody else in the database has. */
export const uniqueEmail = (label: string) => `${label}-${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}@example.com`

/** An actor for a session the page already has (the login from auth.setup.ts), so older specs can use the same helpers. */
export function actorFromToken(token: string): Actor {
  return { email: '', token, userId: '', name: '' }
}

/** Signs a fresh local-stack user in (the local backend creates the account on first sign-in). */
export async function newActor(request: APIRequestContext, label: string): Promise<Actor> {
  const email = uniqueEmail(label)
  const res = await request.post(`${BACKEND}/api/v1/auth/local`, { data: { email, password: 'conductor' } })
  expect(res.ok(), await res.text()).toBeTruthy()
  const body = await res.json() as { accessToken: string; user: { id: string; name?: string } }
  return { email, token: body.accessToken, userId: body.user.id, name: body.user.name ?? email }
}

/** A browser context already signed in as `actor` (cookie and local storage, as the login page leaves them). */
export async function contextFor(browser: Browser, actor: Actor): Promise<BrowserContext> {
  assertLocalUrl('PW_BASE_URL', FRONTEND_ORIGIN)
  const origin = new URL(FRONTEND_ORIGIN)
  return browser.newContext({
    baseURL: FRONTEND_ORIGIN,
    viewport: { width: 1440, height: 900 },
    storageState: {
      cookies: [{
        name: 'access_token', value: actor.token, domain: origin.hostname, path: '/',
        expires: Math.floor(Date.now() / 1000) + 3600, httpOnly: false, secure: false, sameSite: 'Lax',
      }],
      origins: [{
        origin: origin.origin,
        localStorage: [
          { name: 'access_token', value: actor.token },
          { name: 'user', value: JSON.stringify({ id: actor.userId, email: actor.email, name: actor.name }) },
        ],
      }],
    },
  })
}

export interface Ids { projectId: string; issueId: string; displayId: string }

export async function createWorkspace(request: APIRequestContext, owner: Actor, label: string): Promise<string> {
  let last = ''
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await request.post(`${BACKEND}/api/v1/projects`, {
      data: { name: `${label} ${Date.now().toString(36)}`, description: 'COND-167 journey' }, headers: authHeaders(owner.token),
    })
    if (res.ok()) return (await res.json()).id as string
    last = `${res.status()} ${await res.text()}`
    if (res.status() < 500) break
  }
  throw new Error(`create project failed: ${last}`)
}

export async function createWorkItem(
  request: APIRequestContext, owner: Actor, projectId: string, title: string, extra: Record<string, unknown> = {},
): Promise<Ids> {
  const res = await request.post(`${BACKEND}/api/v2/projects/${projectId}/work-items`, {
    data: { workflow: 'ENGINEERING', type: 'PRD', title, ...extra }, headers: authHeaders(owner.token),
  })
  expect(res.ok(), await res.text()).toBeTruthy()
  const issue = await res.json() as { id: string; displayId: string }
  return { projectId, issueId: issue.id, displayId: issue.displayId }
}

/** The owner's Workspace with one Work Item in it: the start of nearly every journey. */
export async function seedWorkItem(request: APIRequestContext, owner: Actor, label: string) {
  const projectId = await createWorkspace(request, owner, label)
  return createWorkItem(request, owner, projectId, `${label} item`)
}

/** Adds a member by inviting them and accepting as them. `roles` of [] is a read-only viewer. */
export async function addMember(
  request: APIRequestContext, owner: Actor, projectId: string, member: Actor, roles: Array<'CREATOR' | 'REVIEWER'>,
) {
  const invite = await request.post(`${BACKEND}/api/v1/projects/${projectId}/invites`, {
    data: { email: member.email, roles }, headers: authHeaders(owner.token),
  })
  expect(invite.ok(), await invite.text()).toBeTruthy()
  const { token } = await invite.json() as { token: string }
  const accept = await request.post(`${BACKEND}/api/v1/invites/${token}/accept`, { headers: authHeaders(member.token) })
  expect(accept.ok(), await accept.text()).toBeTruthy()
}

const docsUrl = (ids: Ids) => `${BACKEND}/api/v2/projects/${ids.projectId}/work-items/${ids.issueId}/documents`

export interface SavedDoc { id: string; filename?: string; contentHash: string }

/** Saves a document the way the web app does (a `web` client, so a base hash is required on an overwrite). */
export async function putDoc(
  request: APIRequestContext, actor: Actor, ids: Ids, filename: string, content: string,
  opts: { contentType?: string; baseContentHash?: string; client?: string; documentId?: string } = {},
): Promise<SavedDoc> {
  const contentType = opts.contentType ?? (filename.endsWith('.html') ? 'text/html' : 'text/markdown')
  const res = await request.put(`${docsUrl(ids)}/${encodeURIComponent(filename)}`, {
    data: { content, contentType, baseContentHash: opts.baseContentHash, documentId: opts.documentId },
    headers: authHeaders(actor.token, { 'X-Conductor-Client': opts.client ?? 'web' }),
  })
  expect(res.ok(), await res.text()).toBeTruthy()
  return await res.json() as SavedDoc
}

export interface DocRow { id: string; filename: string; contentType: string; contentHash: string; pastFilenames?: string[] }

export async function listDocs(request: APIRequestContext, actor: Actor, ids: Ids): Promise<DocRow[]> {
  const res = await request.get(docsUrl(ids), { headers: authHeaders(actor.token) })
  expect(res.ok(), await res.text()).toBeTruthy()
  return await res.json() as DocRow[]
}

/** A document's stored text and hash, read by id (so a rename cannot change what is read). */
export async function readDoc(request: APIRequestContext, actor: Actor, ids: Ids, docId: string) {
  const res = await request.get(`${docsUrl(ids)}/${docId}`, { headers: authHeaders(actor.token) })
  expect(res.ok(), await res.text()).toBeTruthy()
  return await res.json() as { id: string; filename: string; content: string; contentHash: string }
}

/** One stored version's text, by filename and number. */
export async function readVersion(request: APIRequestContext, actor: Actor, ids: Ids, filename: string, n: number) {
  const res = await request.get(`${docsUrl(ids)}/${encodeURIComponent(filename)}/versions/${n}`, { headers: authHeaders(actor.token) })
  expect(res.ok(), await res.text()).toBeTruthy()
  return await res.json() as { content: string; number?: number; source?: string }
}

export async function listVersions(request: APIRequestContext, actor: Actor, ids: Ids, filename: string) {
  const res = await request.get(`${docsUrl(ids)}/${encodeURIComponent(filename)}/versions`, { headers: authHeaders(actor.token) })
  expect(res.ok(), await res.text()).toBeTruthy()
  const body = await res.json() as { versions: Array<{ number: number; name?: string | null; source: string; author: { userId: string; label: string } }> }
  return body.versions
}

export async function renameViaApi(request: APIRequestContext, actor: Actor, ids: Ids, docId: string, filename: string) {
  const res = await request.post(`${docsUrl(ids)}/${docId}/rename`, { data: { filename }, headers: authHeaders(actor.token) })
  expect(res.ok(), await res.text()).toBeTruthy()
}

export function workItemUrl(ids: Ids, query = '') {
  return `/app/projects/${ids.projectId}/engineering/issues/${ids.displayId}${query}`
}

/** Opens the Work Item page, optionally on a document, with the Workspace chosen as the app expects. */
export async function openWorkItem(page: Page, ids: Ids, query = '') {
  await page.goto('/app/projects')
  await page.evaluate((id) => localStorage.setItem('active_project_id', id), ids.projectId)
  await page.goto(workItemUrl(ids, query))
}

export async function openInNewPage(context: BrowserContext, ids: Ids, query = '') {
  const page = await context.newPage()
  await openWorkItem(page, ids, query)
  return page
}

/** Saves a numbered screenshot of a journey step under the evidence folder. */
export function shooter(journey: string) {
  const dir = path.join(EVIDENCE_DIR, journey)
  mkdirSync(dir, { recursive: true })
  let n = 0
  return async (page: Page, step: string) => {
    n += 1
    await page.screenshot({ path: path.join(dir, `${String(n).padStart(2, '0')}-${step}.png`) })
  }
}
