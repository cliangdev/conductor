import { test, expect } from '@playwright/test'
import { setActiveProjectInStorage } from './helpers'
import { actorFromToken, createWorkItem, createWorkspace, putDoc } from './doc-editing-stack'

async function getAuthToken(page: import('@playwright/test').Page): Promise<string> {
  return page.evaluate(() => localStorage.getItem('access_token') ?? '')
}

// Seeds through the v2 Work Item and document routes (the v1 issue surface is retired).
async function createProjectViaApi(token: string, request: import('@playwright/test').APIRequestContext) {
  return { id: await createWorkspace(request, actorFromToken(token), 'E2E Doc Render') }
}

async function createIssueViaApi(
  token: string,
  projectId: string,
  request: import('@playwright/test').APIRequestContext
) {
  const title = `Doc Render Test Issue ${Date.now()}`
  const ids = await createWorkItem(request, actorFromToken(token), projectId, title)
  return { id: ids.issueId, title }
}

async function createDocumentViaApi(
  token: string,
  projectId: string,
  issueId: string,
  content: string,
  request: import('@playwright/test').APIRequestContext
) {
  const saved = await putDoc(request, actorFromToken(token), { projectId, issueId, displayId: '' }, 'prd.md', content)
  return { id: saved.id, filename: 'prd.md' }
}

const MARKDOWN_CONTENT = `# Product Requirements Document

## Overview

This PRD describes the **feature requirements** for the new system.

## Goals

- Improve user onboarding
- Reduce time to first value

## Non-Goals

This document does _not_ cover infrastructure changes.
`

test('markdown PRD renders headings and formatted text in issue detail', async ({ page, request }) => {
  await page.goto('/app/projects')
  await page.waitForURL(/\/app\/projects/, { timeout: 15000 })

  const token = await getAuthToken(page)
  expect(token).toBeTruthy()

  const project = await createProjectViaApi(token, request)
  const issue = await createIssueViaApi(token, project.id, request)
  await createDocumentViaApi(token, project.id, issue.id, MARKDOWN_CONTENT, request)

  await setActiveProjectInStorage(page, project.id)
  await page.goto(`/app/projects/${project.id}/issues/${issue.id}`)
  await expect(page.getByRole('heading', { name: issue.title, level: 1 }).first()).toBeVisible({ timeout: 15000 })

  // The sidebar should list the document filename
  await expect(page.getByText('prd.md')).toBeVisible({ timeout: 10000 })

  // Markdown headings render as semantic heading elements
  await expect(page.getByRole('heading', { name: 'Product Requirements Document' })).toBeVisible({ timeout: 10000 })
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Goals', exact: true })).toBeVisible()

  // Bold text renders as <strong>
  await expect(page.locator('strong').filter({ hasText: 'feature requirements' })).toBeVisible()

  // Italic text renders as <em>
  await expect(page.locator('em').filter({ hasText: 'not' })).toBeVisible()

  // List items render
  await expect(page.getByText('Improve user onboarding')).toBeVisible()
  await expect(page.getByText('Reduce time to first value')).toBeVisible()
})

test('markdown PRD is auto-selected when it is the only document', async ({ page, request }) => {
  await page.goto('/app/projects')
  await page.waitForURL(/\/app\/projects/, { timeout: 15000 })

  const token = await getAuthToken(page)
  const project = await createProjectViaApi(token, request)
  const issue = await createIssueViaApi(token, project.id, request)
  await createDocumentViaApi(token, project.id, issue.id, MARKDOWN_CONTENT, request)

  await setActiveProjectInStorage(page, project.id)
  await page.goto(`/app/projects/${project.id}/issues/${issue.id}`)
  await expect(page.getByRole('heading', { name: issue.title, level: 1 }).first()).toBeVisible({ timeout: 15000 })

  // The document is auto-selected — main area shows rendered content without clicking
  await expect(page.getByRole('heading', { name: 'Product Requirements Document' })).toBeVisible({ timeout: 10000 })

  // Documents are tabs: the only document's tab is the selected one.
  await expect(page.getByRole('tab', { name: /^prd\.md/ })).toHaveAttribute('aria-selected', 'true')
})
