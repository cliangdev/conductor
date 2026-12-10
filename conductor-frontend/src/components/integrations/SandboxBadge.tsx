import { Badge } from '@/components/ui/badge';

/** Marks a TikTok connection or destination authorized under the sandbox app. Production shows nothing. */
export function SandboxBadge({ environment }: { environment?: string | null }) {
  if (environment !== 'sandbox') return null;
  return (
    <Badge variant="status-progress" className="px-1.5 py-0 text-[10px] leading-4" data-testid="sandbox-badge">
      Sandbox
    </Badge>
  );
}
