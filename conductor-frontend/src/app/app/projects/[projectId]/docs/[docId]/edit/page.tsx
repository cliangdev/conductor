'use client'

export const dynamic = 'force-dynamic'

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useAuth } from '@/contexts/AuthContext'
import { apiErrorMessage } from '@/lib/api'
import { getDoc, updateDoc } from '@/lib/docs-api'
import type { ProjectDoc } from '@/lib/docs-api'
import { DocEditor } from '@/components/docs/DocEditor'
import { usePermissions } from '@/contexts/PermissionsContext'

export default function DocEditPage() {
  const { projectId, docId } = useParams<{ projectId: string; docId: string }>()
  const { accessToken } = useAuth()
  const router = useRouter()

  const [doc, setDoc] = useState<ProjectDoc | null>(null)
  const { can, loading: permissionsLoading } = usePermissions()
  const canEdit = can('doc.edit')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!accessToken) return

    async function load() {
      try {
        setDoc(await getDoc(projectId, docId, accessToken!))
      } catch (err) {
        setError(apiErrorMessage(err, 'Failed to load document'))
      } finally {
        setLoading(false)
      }
    }

    load()
  }, [accessToken, projectId, docId])

  function toVersion(d: ProjectDoc) {
    return { content: d.content ?? '', hash: d.contentHash ?? '' }
  }

  async function save(value: string, baseHash: string) {
    return toVersion(await updateDoc(projectId, docId, value, accessToken!, baseHash))
  }

  async function loadLatest() {
    return toVersion(await getDoc(projectId, docId, accessToken!))
  }

  async function uploadImage(file: File) {
    const formData = new FormData()
    formData.append('image', file)
    const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? ''
    const res = await fetch(`${apiUrl}/api/v1/projects/${projectId}/docs/${docId}/images`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: formData,
    })
    if (!res.ok) throw new Error((await res.text()) || `Upload failed (${res.status})`)
    return (await res.json()) as { markdownSnippet: string }
  }

  function handleSaved() {
    router.push(`/app/projects/${projectId}/docs/${docId}`)
  }

  function handleCancel() {
    router.push(`/app/projects/${projectId}/docs/${docId}`)
  }

  // Wait for the role too: the editor closes itself for a reader, so an unresolved role must not look like one.
  if (loading || permissionsLoading) {
    return (
      <div className="flex items-center justify-center h-64 text-muted-foreground">
        Loading…
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-center justify-center h-64 text-destructive">
        Error: {error}
      </div>
    )
  }

  if (!doc) return null

  return (
    <div className="flex flex-col h-full">
      <DocEditor
        initialContent={doc.content ?? ''}
        initialHash={doc.contentHash ?? ''}
        title={doc.title}
        canEdit={canEdit}
        save={save}
        loadLatest={loadLatest}
        uploadImage={uploadImage}
        onSaved={handleSaved}
        onCancel={handleCancel}
      />
    </div>
  )
}
