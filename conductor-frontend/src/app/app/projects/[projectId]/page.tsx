import { headers } from 'next/headers'
import { redirect } from 'next/navigation'
import { MyReviewsList } from '@/components/workitems/MyReviewsList'
import { isMobileRequest } from '@/lib/mobileRequest'

export const dynamic = 'force-dynamic'

// The workspace overview lives on the Issues list as its Plans tab. Phones open on the user's pending
// reviews first; everything else is redirected server-side as before.
export default async function ProjectHomePage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  const fallbackHref = `/app/projects/${projectId}/engineering/issues?view=plans`
  if (!isMobileRequest(await headers())) redirect(fallbackHref)
  return <MyReviewsList projectId={projectId} fallbackHref={fallbackHref} />
}
