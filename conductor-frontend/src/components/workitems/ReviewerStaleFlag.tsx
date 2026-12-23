import type { ChangedDocument } from '@/components/workitems/detailTypes'

/**
 * "Changed since you reviewed": shown under a reviewer whose latest verdict predates a change to the item's
 * documents. Text, not colour alone. Each changed document with a known version pair links to the History
 * compare view. A plain anchor on purpose: the detail page reads `?doc=` / `compare=` on arrival.
 */
export function ReviewerStaleFlag({ changedDocuments }: { changedDocuments?: ChangedDocument[] }) {
  if (!changedDocuments || changedDocuments.length === 0) return null
  return (
    <div data-testid="reviewer-stale-flag" className="mt-1 ml-7 text-xs">
      <p className="font-medium text-status-progress">Changed since you reviewed</p>
      <ul className="mt-0.5 space-y-0.5">
        {changedDocuments.map((doc) => (
          <li key={doc.documentId} className="truncate">
            {doc.change === 'added' || doc.change === 'removed' ? (
              <>
                <span className="font-medium text-foreground">{doc.change === 'added' ? 'Added:' : 'Removed:'}</span>{' '}
                <span className="text-muted-foreground">{doc.filename}</span>
              </>
            ) : doc.fromVersion != null && doc.toVersion != null ? (
              <a
                href={`?doc=${encodeURIComponent(doc.filename)}&compare=${doc.fromVersion}..${doc.toVersion}`}
                aria-label={`Compare ${doc.filename}, version ${doc.fromVersion} with version ${doc.toVersion}`}
                className="text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                {doc.filename} v{doc.fromVersion} to v{doc.toVersion}
              </a>
            ) : (
              <span className="text-muted-foreground">{doc.filename}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
