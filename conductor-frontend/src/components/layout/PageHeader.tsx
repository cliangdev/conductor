import Link from 'next/link';
import { MoreHorizontal } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useSetPageTitle } from '@/contexts/PageTitleContext';
import { cn } from '@/lib/utils';

export interface PageHeaderAction {
  label: string;
  onSelect?: () => void;
  href?: string;
  disabled?: boolean;
}

function PublishPageTitle({ title }: { title: string }) {
  useSetPageTitle(title);
  return null;
}

function OverflowActions({ actions }: { actions: PageHeaderAction[] }) {
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon" aria-label="More actions" className="md:hidden">
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {actions.map((a) =>
            a.href ? (
              <DropdownMenuItem key={a.label} asChild disabled={a.disabled}>
                <Link href={a.href}>{a.label}</Link>
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem key={a.label} disabled={a.disabled} onSelect={() => a.onSelect?.()}>
                {a.label}
              </DropdownMenuItem>
            ),
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {actions.map((a) =>
        a.href ? (
          <Link
            key={a.label}
            href={a.href}
            className={cn(buttonVariants({ variant: 'outline' }), 'hidden md:inline-flex')}
          >
            {a.label}
          </Link>
        ) : (
          <Button
            key={a.label}
            variant="outline"
            disabled={a.disabled}
            onClick={a.onSelect}
            className="hidden md:inline-flex"
          >
            {a.label}
          </Button>
        ),
      )}
    </>
  );
}

export interface Crumb {
  label: string;
  href?: string;
}

/**
 * Breadcrumb trail that mirrors the URL/sidebar hierarchy. Ancestor crumbs
 * (those with an `href`) render as links; the final crumb is the current page
 * and renders muted, non-interactive. Long labels truncate so the row never
 * overflows on narrow viewports.
 */
export function Breadcrumb({ items, className }: { items: Crumb[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <nav
      aria-label="Breadcrumb"
      className={cn('flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground', className)}
    >
      {items.map((item, i) => {
        const isLast = i === items.length - 1;
        return (
          <span key={`${item.label}-${i}`} className="flex items-center gap-1.5 min-w-0">
            {item.href && !isLast ? (
              <Link
                href={item.href}
                className="max-w-[12rem] truncate hover:text-foreground hover:underline"
                title={item.label}
              >
                {item.label}
              </Link>
            ) : (
              <span
                className={cn('max-w-[12rem] truncate', isLast && 'text-foreground')}
                title={item.label}
                aria-current={isLast ? 'page' : undefined}
              >
                {item.label}
              </span>
            )}
            {!isLast && <span aria-hidden className="text-muted-foreground/60">/</span>}
          </span>
        );
      })}
    </nav>
  );
}

/**
 * Standard page header used across the app so every screen shares one chrome:
 * a breadcrumb that reflects where you are, a consistent title, optional status
 * badge / description, and a right-aligned actions slot. Header row wraps on
 * small screens so the title and actions never clip.
 */
export function PageHeader({
  breadcrumbs,
  title,
  status,
  description,
  actions,
  primaryAction,
  overflowActions,
  className,
}: {
  breadcrumbs?: Crumb[];
  title: React.ReactNode;
  status?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /** Opt-in: stays visible at every width. */
  primaryAction?: React.ReactNode;
  /** Opt-in: secondary actions; a "More actions" menu below md, inline buttons from md up. */
  overflowActions?: PageHeaderAction[];
  className?: string;
}) {
  return (
    <div className={cn('mb-6', className)}>
      {typeof title === 'string' && <PublishPageTitle title={title} />}
      {breadcrumbs && breadcrumbs.length > 0 && <Breadcrumb items={breadcrumbs} className="mb-2" />}
      <div className="flex flex-row flex-wrap gap-3 md:flex-wrap md:items-start md:justify-between">
        <div className="min-w-0 max-md:flex-1 max-md:basis-[12rem]">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-semibold text-foreground">{title}</h1>
            {status}
          </div>
          {description && <p className="text-sm text-muted-foreground mt-1">{description}</p>}
        </div>
        {actions && <div className="flex max-w-full flex-wrap items-center gap-2 max-md:ml-auto md:shrink-0">{actions}</div>}
        {(primaryAction || (overflowActions && overflowActions.length > 0)) && (
          <div className="flex max-w-full items-center gap-2 max-md:ml-auto md:shrink-0">
            {primaryAction}
            {overflowActions && overflowActions.length > 0 && <OverflowActions actions={overflowActions} />}
          </div>
        )}
      </div>
    </div>
  );
}
