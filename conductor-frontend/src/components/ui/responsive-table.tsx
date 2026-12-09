'use client'

import type { KeyboardEvent, ReactNode } from 'react'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { cn } from '@/lib/utils'

export type ResponsiveColumnRole = 'primary' | 'badge' | 'meta' | 'actions'

export interface ResponsiveColumn<Row> {
  key: string
  /** Label shown beside the value for `meta` cells. Ignored for the other roles. */
  header?: ReactNode
  /** primary: card title. badge: status chip beside the title. meta: label/value line. actions: always-visible footer. */
  role?: ResponsiveColumnRole
  render: (row: Row, index: number) => ReactNode
}

export interface ResponsiveTableProps<Row> {
  /** Needed for `mobile="cards"`; omit for `scroll`. */
  rows?: readonly Row[]
  rowKey?: (row: Row, index: number) => string
  /** The existing `<table>` markup. Rendered untouched at md+, so the desktop look never changes. */
  children: ReactNode
  /** Card layout (cards, default) or the table itself inside a contained horizontal scroller (scroll). */
  mobile?: 'cards' | 'scroll'
  /** Describes each card below md. Required for `mobile="cards"`. */
  columns?: readonly ResponsiveColumn<Row>[]
  /** Tapping the card (not its actions) triggers this. */
  onRowClick?: (row: Row) => void
  className?: string
}

function stop(e: { stopPropagation: () => void }) {
  e.stopPropagation()
}

function ResponsiveCard<Row>({
  row,
  index,
  columns,
  onRowClick,
}: {
  row: Row
  index: number
  columns: readonly ResponsiveColumn<Row>[]
  onRowClick?: (row: Row) => void
}) {
  const withRole = (role: ResponsiveColumnRole) => columns.filter((c) => (c.role ?? 'meta') === role)
  const primary = withRole('primary')
  const badges = withRole('badge')
  const meta = withRole('meta')
  const actions = withRole('actions')

  const onKeyDown = onRowClick
    ? (e: KeyboardEvent<HTMLDivElement>) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onRowClick(row)
        }
      }
    : undefined

  return (
    <div
      data-testid="responsive-card"
      className={cn(
        'min-w-0 space-y-2 px-3 py-3',
        onRowClick && 'cursor-pointer transition-colors hover:bg-muted',
      )}
      onClick={onRowClick ? () => onRowClick(row) : undefined}
      onKeyDown={onKeyDown}
      tabIndex={onRowClick ? 0 : undefined}
    >
      {(primary.length > 0 || badges.length > 0) && (
        <div className="flex min-w-0 items-start justify-between gap-2">
          <div className="min-w-0 flex-1 break-words text-sm font-medium text-foreground">
            {primary.map((c) => (
              <div key={c.key}>{c.render(row, index)}</div>
            ))}
          </div>
          {badges.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
              {badges.map((c) => (
                <div key={c.key}>{c.render(row, index)}</div>
              ))}
            </div>
          )}
        </div>
      )}
      {meta.length > 0 && (
        <dl className="space-y-1 text-sm">
          {meta.map((c) => (
            <div key={c.key} className="flex min-w-0 items-baseline justify-between gap-3">
              {c.header != null && <dt className="shrink-0 text-xs text-muted-foreground">{c.header}</dt>}
              <dd className="min-w-0 break-words text-right text-foreground">{c.render(row, index)}</dd>
            </div>
          ))}
        </dl>
      )}
      {actions.length > 0 && (
        <div
          className="flex flex-wrap items-center justify-end gap-2 pt-1"
          onClick={stop}
          onKeyDown={stop}
        >
          {actions.map((c) => (
            <div key={c.key}>{c.render(row, index)}</div>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Table at md+ (the children, untouched), stacked cards below md, or - for wide numeric tables -
 * the same table inside a contained horizontal scroller.
 */
export function ResponsiveTable<Row>({
  rows = [],
  rowKey = (_row, index) => String(index),
  children,
  mobile = 'cards',
  columns,
  onRowClick,
  className,
}: ResponsiveTableProps<Row>) {
  const isDesktop = useIsDesktop()

  if (isDesktop) return <>{children}</>

  if (mobile === 'scroll' || !columns) {
    return (
      <div className={cn('max-w-full overflow-x-auto max-md:[&_table]:min-w-max', className)}>{children}</div>
    )
  }

  return (
    <div className={cn('min-w-0 divide-y divide-border', className)}>
      {rows.map((row, index) => (
        <ResponsiveCard
          key={rowKey(row, index)}
          row={row}
          index={index}
          columns={columns}
          onRowClick={onRowClick}
        />
      ))}
    </div>
  )
}
