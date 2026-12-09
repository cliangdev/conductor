'use client'

import { useEffect } from 'react'
import { useParams, useRouter } from 'next/navigation'

export const dynamic = 'force-dynamic'

/** Agent memory moved under Knowledge — keep old links and bookmarks working. */
export default function MemoryRedirectPage() {
  const { projectId } = useParams<{ projectId: string }>()
  const router = useRouter()

  useEffect(() => {
    router.replace(`/app/projects/${projectId}/knowledge/memory`)
  }, [projectId, router])

  return null
}
