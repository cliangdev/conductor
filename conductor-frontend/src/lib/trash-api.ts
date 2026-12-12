import { apiGet, apiPost } from '@/lib/api'

/** One thing in the Workspace trash. `kind` says what it was; today only `project_doc`. */
export interface TrashItem {
  kind: string
  id: string
  name: string
  /** Where it lived, e.g. `Docs/Specs`. */
  location: string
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
