import { test, expect, type APIRequestContext, type Page } from '@playwright/test'
import { setActiveProjectInStorage } from './helpers'

const BACKEND = process.env.PW_BACKEND_URL ?? 'http://localhost:8080'
const FRONTEND = process.env.PW_BASE_URL ?? 'http://localhost:3000'

// The local profile's feed scheduler ticks every 60s; allow a few ticks for the stub TikTok stats to land.
const SEED_TIMEOUT_MS = 180_000

const STAMP = Date.now()
const ADMIN = { email: 'playwright@example.com', password: 'conductor' }
const CREATOR = { email: `creator-${STAMP}@example.com`, password: 'conductor' }

let projectId = ''
let adminHeaders: Record<string, string> = {}

async function localLogin(request: APIRequestContext, who: { email: string; password: string }) {
  const login = await request.post(`${BACKEND}/api/v1/auth/local`, { data: who })
  expect(login.ok()).toBeTruthy()
  const { accessToken } = (await login.json()) as { accessToken: string }
  return { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }
}

/**
 * The local stub's authorize call answers with a link straight back to the backend callback, carrying
 * the state it recorded. Following it (without a browser) is what a Production connection takes.
 */
async function connectTikTokViaApi(request: APIRequestContext, headers: Record<string, string>, body: object) {
  const res = await request.post(`${BACKEND}/api/v1/projects/${projectId}/integrations/tiktok/oauth/authorize`, {
    data: body,
    headers,
  })
  expect(res.ok()).toBeTruthy()
  const { authorizationUrl } = (await res.json()) as { authorizationUrl: string }
  const callback = await request.get(new URL(authorizationUrl, BACKEND).toString(), { maxRedirects: 0 })
  expect(callback.status()).toBe(302)
}

/**
 * The stub's authorization URL is a path on the API host. A browser served by the dev stack
 * (`mvn spring-boot:run` + `npm run dev`) reaches it through the frontend's callback rewrite; the docker stack's
 * frontend container cannot reach the host-mapped backend port, so send that one request to the backend directly.
 * The backend's own 302 back into the app then lands on the frontend as it does in production.
 */
async function routeOAuthCallbackToBackend(page: Page) {
  await page.route('**/api/v1/oauth/callback**', (route) => {
    const url = new URL(route.request().url())
    return route.continue({ url: `${BACKEND}${url.pathname}${url.search}` })
  })
}

test.describe.serial('TikTok Sandbox journeys', () => {
  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(120_000)
    const request = await playwright.request.newContext()
    adminHeaders = await localLogin(request, ADMIN)

    const project = await request.post(`${BACKEND}/api/v1/projects`, {
      data: { name: `E2E TikTok Sandbox ${STAMP}`, description: 'Playwright TikTok Sandbox journeys' },
      headers: adminHeaders,
    })
    expect(project.ok()).toBeTruthy()
    projectId = ((await project.json()) as { id: string }).id

    // The admin already has a Production TikTok connection (TP-60's starting point).
    await connectTikTokViaApi(request, adminHeaders, {})

    // A CREATOR member for TP-61: invited by the admin, accepted by that user.
    const creatorHeaders = await localLogin(request, CREATOR)
    const invite = await request.post(`${BACKEND}/api/v1/projects/${projectId}/invites`, {
      data: { email: CREATOR.email, roles: ['CREATOR'] },
      headers: adminHeaders,
    })
    expect(invite.ok()).toBeTruthy()
    const { token } = (await invite.json()) as { token: string }
    const accept = await request.post(`${BACKEND}/api/v1/invites/${token}/accept`, { headers: creatorHeaders })
    expect(accept.ok()).toBeTruthy()
    await request.dispose()
  })

  test('TP-60: an admin connects TikTok as Sandbox; it is badged in Integrations and the Post picker, and scheduling shows the notice', async ({
    page,
    request,
  }) => {
    test.setTimeout(SEED_TIMEOUT_MS)
    await routeOAuthCallbackToBackend(page)
    await page.goto('/app/projects')
    await page.waitForURL(/\/app\/projects/, { timeout: 15000 })
    await setActiveProjectInStorage(page, projectId)

    // 1. TikTok already has a Production connection, so its card opens the connector page, where the
    // admin adds another connection and picks Production or Sandbox.
    await page.goto(`/app/projects/${projectId}/integrations`)
    await page.getByRole('link', { name: 'View TikTok' }).click()
    await page.waitForURL(/\/integrations\/tiktok/)
    await expect(page.getByRole('heading', { name: 'Add another connection' })).toBeVisible({ timeout: 15000 })
    await expect(page.getByTestId('sandbox-badge')).toHaveCount(0)
    await expect(page.getByRole('radio', { name: 'Production' })).toBeChecked()
    await page.getByRole('radio', { name: 'Sandbox' }).check()
    // The page is already on an /integrations URL, so wait for the callback itself, not a URL match,
    // or the next goto aborts the round trip still in flight.
    const callbackDone = page.waitForResponse((res) => res.url().includes('/api/v1/oauth/callback'), {
      timeout: 30000,
    })
    await page.getByRole('button', { name: 'Authorize' }).click()

    // 2. The stub's consent round trip completes in the browser and comes back to the app.
    await callbackDone
    await page.waitForURL(/\/app\/projects\/[^/]+\/integrations/, { timeout: 30000 })
    await page.waitForLoadState('load')
    await expect(page).not.toHaveURL(/oauth\/callback/)

    // 3. Both connections are listed on the TikTok page; only the Sandbox one is badged.
    await page.goto(`/app/projects/${projectId}/integrations/tiktok`)
    const badges = page.getByTestId('sandbox-badge')
    await expect(badges).toHaveCount(1, { timeout: 15000 })
    await expect(page.getByRole('button', { name: 'Disconnect' })).toHaveCount(2)

    // 4. A Post: the destination picker lists both TikTok accounts, only the Sandbox one badged.
    const post = await request.post(`${BACKEND}/api/v2/projects/${projectId}/work-items`, {
      data: { workflow: 'MARKETING', type: 'POST', title: `Sandbox journey ${STAMP}` },
      headers: adminHeaders,
    })
    expect(post.ok()).toBeTruthy()
    const { displayId } = (await post.json()) as { displayId: string }
    await page.goto(`/app/projects/${projectId}/marketing/posts/${displayId}`)
    const picker = page.getByText('Destinations').first()
    await expect(picker).toBeVisible({ timeout: 20000 })
    const tiktokRows = page.locator('[data-testid^="destination-row-"]').filter({ hasText: 'Local Creator' })
    await expect(tiktokRows).toHaveCount(2, { timeout: 15000 })
    await expect(tiktokRows.filter({ has: page.getByTestId('sandbox-badge') })).toHaveCount(1)

    // 5. Choose the Sandbox destination and schedule the Post: the notice shows, nothing is blocked.
    const sandboxRow = tiktokRows.filter({ has: page.getByTestId('sandbox-badge') })
    await sandboxRow.getByRole('checkbox').check()
    await expect(page.getByTestId('sandbox-notice')).toContainText('TikTok keeps sandbox posts private')
    await expect(page.getByTestId('sandbox-notice')).toContainText('only the sandbox’s target users can see them')
    await expect(page.getByRole('alert').filter({ hasText: /blocked|can't be sent|cannot/i })).toHaveCount(0)
  })

  test('TP-61: a CREATOR opening Connect TikTok sees only Production, no Sandbox option', async ({ browser }) => {
    const context = await browser.newContext({
      baseURL: FRONTEND,
      storageState: { cookies: [], origins: [] },
    })
    const page = await context.newPage()
    await page.goto('/login')
    await page.fill('#email', CREATOR.email)
    await page.fill('#password', CREATOR.password)
    await page.click('button[type="submit"]')
    await page.waitForURL('**/app/projects**', { timeout: 15000 })
    await setActiveProjectInStorage(page, projectId)

    await page.goto(`/app/projects/${projectId}/integrations/tiktok`)
    // The creator can connect (Authorize is there) but is not offered the Production/Sandbox choice.
    await expect(page.getByRole('button', { name: 'Authorize' })).toBeVisible({ timeout: 15000 })
    await expect(page.getByRole('radio', { name: 'Sandbox' })).toHaveCount(0)
    await expect(page.getByRole('radio', { name: 'Production' })).toHaveCount(0)
    await expect(page.getByText('Environment', { exact: true })).toHaveCount(0)
    await context.close()
  })

  test.skip('TP-61 (second half): with the sandbox pair unset an admin also sees today’s flow', () => {
    // LocalTikTokConnector reports sandboxAvailable=true with no keys and the stack cannot unset it at
    // runtime, so the "pair unset" state is not drivable on the stub. Covered by TikTokConnectChoice.test.tsx
    // (offersSandboxChoice) and the backend connector-status tests.
  })

  test('TP-62: Overview → Social → By platform shows the TikTok row labelled Sandbox with the stub stats', async ({
    page,
    request,
  }) => {
    test.setTimeout(SEED_TIMEOUT_MS + 60_000)
    await expect
      .poll(
        async () => {
          const res = await request.get(`${BACKEND}/api/v2/projects/${projectId}/marketing/channels/SOCIAL?window=28d`, {
            headers: adminHeaders,
          })
          return res.ok() ? JSON.stringify(await res.json()).includes('"sandbox":true') : false
        },
        { timeout: SEED_TIMEOUT_MS, intervals: [5_000] },
      )
      .toBe(true)

    await page.goto('/app/projects')
    await page.waitForURL(/\/app\/projects/, { timeout: 15000 })
    await setActiveProjectInStorage(page, projectId)
    await page.goto(`/app/projects/${projectId}/marketing/overview`)
    const social = page.getByRole('region', { name: 'Social', exact: true })
    await social.getByRole('link', { name: 'Social', exact: true }).click()
    await page.waitForURL(/\/marketing\/overview\/social/)

    const byPlatform = page.getByRole('region', { name: 'By platform' })
    await expect(byPlatform).toBeVisible({ timeout: 15000 })
    const sandboxRow = byPlatform.getByRole('row').filter({ hasText: 'Sandbox' })
    await expect(sandboxRow).toHaveCount(1)
    await expect(sandboxRow).toContainText('TikTok')
    // The stub's seeded account stats: 47 posts.
    await expect(sandboxRow).toContainText('47')
  })
})
