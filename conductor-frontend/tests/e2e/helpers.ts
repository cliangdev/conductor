import { expect, type APIRequestContext, type Page } from '@playwright/test'

/**
 * Set the active project in localStorage so the navbar project selector reflects it.
 * Call this before navigating to a project URL in tests that create projects via API.
 */
export async function setActiveProjectInStorage(page: Page, projectId: string) {
  await page.evaluate((id) => localStorage.setItem('active_project_id', id), projectId)
}

/**
 * Assert the project selector dropdown trigger shows the given project name.
 */
export async function expectActiveProject(page: Page, projectName: string) {
  await expect(page.getByTestId('project-selector')).toContainText(projectName)
}

/**
 * Open the project selector dropdown and switch to the given project by name.
 */
export async function selectProject(page: Page, projectName: string) {
  await page.getByTestId('project-selector').click()
  await page.getByRole('menuitem', { name: projectName, exact: true }).click()
}

/**
 * Creates a project, retrying a 500. Two spec files running on parallel workers can ask for the same derived project
 * key in the same instant; the backend's key check-then-insert then loses the race (unique constraint, HTTP 500).
 */
export async function createProjectWithRetry(
  request: APIRequestContext, headers: Record<string, string>, backend: string, name: string,
) {
  let last = ''
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await request.post(`${backend}/api/v1/projects`, { data: { name, description: 'COND-138 journey' }, headers })
    if (res.ok()) return res.json()
    last = `${res.status()} ${await res.text()}`
    if (res.status() < 500) break
  }
  throw new Error(`create project failed: ${last}`)
}
