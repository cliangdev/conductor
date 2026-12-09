'use client';

import Link from 'next/link';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { ResizableRail } from '@/components/layout/ResizableRail';
import { PageContainer } from '@/components/layout/PageContainer';
import { usePermissions } from '@/contexts/PermissionsContext';
import { SETTINGS_NAV, visibleNavEntries } from '@/lib/navigation';
import { cn } from '@/lib/utils';

/**
 * Persistent shell for the Settings section — the settings area's own sub-nav rail, replacing the
 * sidebar's old always-expanded Settings subtree (issue #290). Same ResizableRail idiom as the
 * Knowledge area (knowledge/layout.tsx). Each leaf page still owns its own `Settings › X`
 * breadcrumb via PageHeader, so this layout only supplies the rail plus the shared PageContainer
 * gutters for the content pane — no duplicate breadcrumb-plus-heading stack.
 */
export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  const { projectId } = useParams<{ projectId: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const { can } = usePermissions();

  const sections = visibleNavEntries(SETTINGS_NAV, can);
  const selectedHref =
    sections
      .map((s) => s.path(projectId))
      .filter((h) => pathname === h || pathname.startsWith(`${h}/`))
      .sort((a, b) => b.length - a.length)[0] ?? '';

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Phones: the rail is replaced by a section selector */}
      <div className="shrink-0 border-b border-border bg-sidebar-bg px-4 py-2 md:hidden">
        <select
          aria-label="Settings section"
          value={selectedHref}
          onChange={(e) => router.push(e.target.value)}
          className="h-11 w-full rounded-md border border-border bg-background px-3 text-base text-foreground"
        >
          {selectedHref === '' && <option value="" disabled>Choose a section</option>}
          {sections.map(({ key, label, path }) => (
            <option key={key} value={path(projectId)}>{label}</option>
          ))}
        </select>
      </div>

      {/* Left rail: settings sections, gated the same way as the Sidebar door and command palette */}
      <div className="hidden md:contents">
      <ResizableRail storageKey="rail_width_settings" className="border-r border-border bg-sidebar-bg" contentClassName="overflow-y-auto py-2 px-1 space-y-0.5">
        {sections.map(({ key, label, icon: Icon, path }) => {
          const href = path(projectId);
          const isActive = pathname === href;
          return (
            <Link prefetch={false}
              key={key}
              href={href}
              aria-current={isActive ? 'page' : undefined}
              className={cn(
                'flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-sm transition-colors',
                isActive
                  ? 'bg-sidebar-active text-sidebar-active-text font-medium'
                  : 'text-foreground hover:bg-sidebar-hover'
              )}
            >
              <Icon className="h-3.5 w-3.5 shrink-0 opacity-70" />
              <span className="truncate">{label}</span>
            </Link>
          );
        })}
      </ResizableRail>
      </div>

      {/* Right panel: the active section */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <PageContainer>{children}</PageContainer>
      </div>
    </div>
  );
}
