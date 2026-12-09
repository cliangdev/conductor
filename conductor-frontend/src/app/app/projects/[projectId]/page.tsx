import { MyReviewsList } from '@/components/workitems/MyReviewsList'

export const dynamic = 'force-dynamic'

// Below md the home opens on the user's pending reviews; desktop (and an empty list) goes on to the
// workspace overview, which lives on the Issues list as its Plans tab.
export default async function ProjectHomePage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params
  return <MyReviewsList projectId={projectId} fallbackHref={`/app/projects/${projectId}/engineering/issues?view=plans`} />
}
