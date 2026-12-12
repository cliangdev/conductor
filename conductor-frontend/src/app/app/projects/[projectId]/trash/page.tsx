'use client'

export const dynamic = 'force-dynamic'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { Trash2Icon } from 'lucide-react'
import { PageContainer } from '@/components/layout/PageContainer'
import { PageHeader } from '@/components/layout/PageHeader'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ConfirmModal } from '@/components/ui/confirm-modal'
import { EmptyState } from '@/components/ui/empty-state'
import { ResponsiveTable } from '@/components/ui/responsive-table'
import { Skeleton } from '@/components/ui/skeleton'
import { toastError, toastSuccess } from '@/components/ui/toast'
import { useAuth } from '@/contexts/AuthContext'
import { useCan } from '@/contexts/PermissionsContext'
import { apiErrorMessage } from '@/lib/api'
import { timeAgo } from '@/lib/format'
import { deleteFromTrash, getTrash, restoreFromTrash } from '@/lib/trash-api'
import type { TrashItem } from '@/lib/trash-api'

const THEAD_CELL = 'text-left px-3 py-2 text-[11.5px] font-semibold uppercase tracking-wide text-muted-foreground'

/** What a trash item's `kind` is called on screen; a kind this build does not know shows as it is. */
const KIND_LABELS: Record<string, string> = {
  project_doc: 'Doc',
  work_item_document: 'Work Item document',
  wiki_page: 'Wiki page',
}

function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind
}

function daysLeftLabel(days: number): string {
  return `${days} ${days === 1 ? 'day' : 'days'} left`
}

/** Where it lived; a link to its Work Item or the Knowledge Center when the item has one. */
function locationCell(item: TrashItem) {
  return item.link ? (
    <Link href={item.link} className="hover:underline">
      {item.location}
    </Link>
  ) : (
    item.location
  )
}

function itemKey(item: TrashItem): string {
  return `${item.kind}:${item.id}`
}

export default function TrashPage() {
  const { projectId } = useParams<{ projectId: string }>()
  const { accessToken } = useAuth()
  const canRestore = useCan('doc.edit')
  const canPurge = useCan('trash.purge')

  const [items, setItems] = useState<TrashItem[]>([])
  const [retentionDays, setRetentionDays] = useState(30)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [restoring, setRestoring] = useState<string | null>(null)
  const [purging, setPurging] = useState<TrashItem | null>(null)
  const [purgeBusy, setPurgeBusy] = useState(false)

  const load = useCallback(async () => {
    if (!accessToken) return
    try {
      const trash = await getTrash(projectId, accessToken)
      setItems(trash.items)
      setRetentionDays(trash.retentionDays)
      setError(null)
    } catch (e) {
      setError(apiErrorMessage(e, 'Failed to load the trash.'))
    } finally {
      setLoading(false)
    }
  }, [accessToken, projectId])

  useEffect(() => {
    void load()
  }, [load])

  async function restore(item: TrashItem) {
    if (!accessToken) return
    setRestoring(itemKey(item))
    try {
      const restored = await restoreFromTrash(projectId, item.kind, item.id, accessToken)
      setItems((current) => current.filter((i) => itemKey(i) !== itemKey(item)))
      toastSuccess(`Restored "${restored?.name ?? item.name}" to ${restored?.location ?? item.location}.`)
    } catch (e) {
      toastError(apiErrorMessage(e, 'Failed to restore.'))
    } finally {
      setRestoring(null)
    }
  }

  async function purge(item: TrashItem) {
    if (!accessToken) return
    setPurgeBusy(true)
    try {
      await deleteFromTrash(projectId, item.kind, item.id, accessToken)
      setItems((current) => current.filter((i) => itemKey(i) !== itemKey(item)))
      toastSuccess(`Permanently deleted "${item.name}".`)
      setPurging(null)
    } catch (e) {
      toastError(apiErrorMessage(e, 'Failed to delete permanently.'))
    } finally {
      setPurgeBusy(false)
    }
  }

  const restoreButton = (item: TrashItem) =>
    canRestore || canPurge ? (
      <div className="flex justify-end gap-2">
        {canRestore ? (
          <Button
            variant="outline"
            size="sm"
            disabled={restoring === itemKey(item)}
            onClick={() => void restore(item)}
          >
            Restore
          </Button>
        ) : null}
        {canPurge ? (
          <Button variant="outline" size="sm" onClick={() => setPurging(item)}>
            Delete permanently
          </Button>
        ) : null}
      </div>
    ) : null

  return (
    <PageContainer>
      <PageHeader
        breadcrumbs={[{ label: 'Docs', href: `/app/projects/${projectId}/docs` }, { label: 'Trash' }]}
        title="Trash"
        description={`Deleted items stay here for ${retentionDays} days. Restoring one puts it back where it was.`}
      />

      {loading ? (
        <div className="space-y-2" data-testid="trash-loading">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : error ? (
        <Alert variant="destructive">
          <div className="flex flex-wrap items-center gap-3">
            <span>{error}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setLoading(true)
                void load()
              }}
            >
              Try again
            </Button>
          </div>
        </Alert>
      ) : items.length === 0 ? (
        <Card>
          <EmptyState
            icon={Trash2Icon}
            title="Trash is empty"
            description={`When you delete a doc, a Work Item document or a wiki page, it waits here for ${retentionDays} days before it is gone for good.`}
          />
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <ResponsiveTable
            rows={items}
            rowKey={itemKey}
            columns={[
              { key: 'name', role: 'primary', render: (i) => i.name },
              { key: 'kind', role: 'badge', render: (i) => kindLabel(i.kind) },
              { key: 'location', header: 'Location', render: locationCell },
              { key: 'by', header: 'Deleted by', render: (i) => i.deletedBy?.name ?? 'Unknown' },
              { key: 'on', header: 'Deleted', render: (i) => timeAgo(i.deletedAt) },
              { key: 'left', header: 'Time left', render: (i) => daysLeftLabel(i.daysLeft) },
              { key: 'actions', role: 'actions', render: restoreButton },
            ]}
          >
            <table className="w-full min-w-[720px]">
              <thead className="bg-muted border-b border-border">
                <tr>
                  <th className={THEAD_CELL}>Kind</th>
                  <th className={THEAD_CELL}>Name</th>
                  <th className={THEAD_CELL}>Location</th>
                  <th className={THEAD_CELL}>Deleted by</th>
                  <th className={THEAD_CELL}>Deleted</th>
                  <th className={THEAD_CELL}>Time left</th>
                  <th className={`${THEAD_CELL} w-56`} />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {items.map((item) => (
                  <tr key={itemKey(item)} className="h-[38px]">
                    <td className="px-3 py-2 text-sm text-muted-foreground">{kindLabel(item.kind)}</td>
                    <td className="px-3 py-2 text-sm font-medium text-foreground">{item.name}</td>
                    <td className="px-3 py-2 text-sm text-muted-foreground">{locationCell(item)}</td>
                    <td className="px-3 py-2 text-sm text-foreground">{item.deletedBy?.name ?? 'Unknown'}</td>
                    <td className="px-3 py-2 text-sm text-muted-foreground">{timeAgo(item.deletedAt)}</td>
                    <td className="px-3 py-2 text-sm text-muted-foreground">{daysLeftLabel(item.daysLeft)}</td>
                    <td className="px-3 py-2 text-right">{restoreButton(item)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ResponsiveTable>
        </Card>
      )}

      <ConfirmModal
        open={purging !== null}
        title="Delete permanently?"
        confirmLabel="Delete permanently"
        busyLabel="Deleting…"
        busy={purgeBusy}
        onConfirm={() => purging && void purge(purging)}
        onCancel={() => setPurging(null)}
      >
        <p className="text-sm text-muted-foreground">
          &ldquo;{purging?.name}&rdquo; and its versions will be deleted now. This cannot be undone.
        </p>
      </ConfirmModal>
    </PageContainer>
  )
}
