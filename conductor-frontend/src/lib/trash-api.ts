import { apiDelete, apiGet, apiPost } from '@/lib/api'

/** One thing in the Workspace trash. `kind` says what it was: `project_doc`, `work_item_document` or `wiki_page`. */
export interface TrashItem {
  kind: string
  id: string
  name: string
  /** Where it lived, e.g. `Docs/Specs`, `COND-12 / prd.md` or a wiki path. */
  location: string
  /** An app path to where it belonged (its Work Item, the Knowledge Center); null for a Project Doc. */
  link?: string | null
  /** `id` is null when an agent or key deleted it. */
  deletedBy?: { id?: string | null; name: string } | null
  deletedAt: string
  daysLeft: number
}

export interface TrashList {
  items: TrashItem[]
  retentionDays: number
}

export interface TrashRestored {
  kind: string
  id: string
  name: string
  location: string
}

export function getTrash(projectId: string, token: string): Promise<TrashList> {
  return apiGet<TrashList>(`/api/v1/projects/${projectId}/trash`, token)
}

export function restoreFromTrash(
  projectId: string,
  kind: string,
  id: string,
  token: string,
): Promise<TrashRestored | undefined> {
  return apiPost<TrashRestored>(
    `/api/v1/projects/${projectId}/trash/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/restore`,
    {},
    token,
  )
}

/** Purges one trashed item now; it cannot be undone. Admin only (403 otherwise). */
export function deleteFromTrash(projectId: string, kind: string, id: string, token: string): Promise<void> {
  return apiDelete(
    `/api/v1/projects/${projectId}/trash/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`,
    token,
  )
}
