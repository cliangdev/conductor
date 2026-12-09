'use client'

export const dynamic = 'force-dynamic'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Modal } from '@/components/ui/modal'
import { useToast } from '@/components/ui/toast'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { MemberRow, roleLabel } from '@/components/members/MemberRow'
import { RoleCheckboxes } from '@/components/members/RoleCheckboxes'
import { PageHeader } from '@/components/layout/PageHeader'
import { useAuth } from '@/contexts/AuthContext'
import { useProject } from '@/contexts/ProjectContext'
import { usePermissions } from '@/contexts/PermissionsContext'
import { apiDelete, apiGet, apiPatch, apiPost, apiErrorMessage } from '@/lib/api'
import { memberRoles } from '@/lib/permissions'
import { settingsBreadcrumbs } from '@/lib/navigation'
import type { Invite, Member, MemberRole } from '@/types'

const DEFAULT_INVITE_ROLES: MemberRole[] = ['CREATOR', 'REVIEWER']

function inviteLink(token: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  return `${origin}/invites/${token}/accept`
}

export default function MembersPage() {
  const params = useParams()
  const projectId = params.projectId as string
  const { accessToken, user } = useAuth()
  const { activeProject } = useProject()
  const { can } = usePermissions()
  const { showToast } = useToast()

  const [members, setMembers] = useState<Member[]>([])
  const [membersLoading, setMembersLoading] = useState(true)
  const [membersError, setMembersError] = useState<string | null>(null)

  const [invites, setInvites] = useState<Invite[]>([])

  const [inviteOpen, setInviteOpen] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRoles, setInviteRoles] = useState<MemberRole[]>(DEFAULT_INVITE_ROLES)
  const [inviteError, setInviteError] = useState<string | null>(null)
  const [inviteSubmitting, setInviteSubmitting] = useState(false)
  const [createdLink, setCreatedLink] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const [removeConfirm, setRemoveConfirm] = useState<{ userId: string; name: string } | null>(null)
  const [removeError, setRemoveError] = useState<string | null>(null)

  const fetchMembers = useCallback(async () => {
    if (!accessToken) return
    try {
      const data = await apiGet<Member[]>(`/api/v1/projects/${projectId}/members`, accessToken)
      setMembers(data)
      setMembersError(null)
    } catch {
      setMembersError('Failed to load members.')
    } finally {
      setMembersLoading(false)
    }
  }, [accessToken, projectId])

  const fetchInvites = useCallback(async () => {
    if (!accessToken) return
    try {
      const data = await apiGet<Invite[]>(`/api/v1/projects/${projectId}/invites`, accessToken)
      setInvites(data)
    } catch {
      // Non-admins may not have access — leave invites empty
      setInvites([])
    }
  }, [accessToken, projectId])

  useEffect(() => {
    fetchMembers()
  }, [fetchMembers])

  const isAdmin = can('members.manage')

  useEffect(() => {
    if (isAdmin) fetchInvites()
  }, [isAdmin, fetchInvites])

  // Role edits are applied locally at once and sent one at a time per member. Each request carries the
  // full set as it stood at the click (built from the latest local state), so two quick clicks cannot
  // overwrite each other with a stale set. A failure puts the member back to the last set the server
  // confirmed and drops that member's still-queued requests, which were built on top of the failed one.
  const confirmedRoles = useRef(new Map<string, MemberRole[]>())
  const patchQueue = useRef(new Map<string, Promise<void>>())
  const pendingPatches = useRef(new Map<string, number>())
  const patchEpoch = useRef(new Map<string, number>())

  function setMemberRoles(userId: string, roles: MemberRole[]) {
    setMembers((prev) => prev.map((m) => (m.userId === userId ? { ...m, roles } : m)))
  }

  function handleRoleChange(userId: string, roles: MemberRole[]) {
    if (!accessToken) return
    if (!confirmedRoles.current.has(userId)) {
      const current = members.find((m) => m.userId === userId)
      confirmedRoles.current.set(userId, memberRoles(current))
    }
    setMemberRoles(userId, roles)
    const epoch = patchEpoch.current.get(userId) ?? 0
    pendingPatches.current.set(userId, (pendingPatches.current.get(userId) ?? 0) + 1)

    const run = async () => {
      try {
        if ((patchEpoch.current.get(userId) ?? 0) !== epoch) return // an earlier request failed
        const updated = await apiPatch<Member>(
          `/api/v1/projects/${projectId}/members/${userId}`,
          { roles },
          accessToken,
        )
        const confirmed = updated && (updated.roles || updated.role) ? memberRoles(updated) : roles
        confirmedRoles.current.set(userId, confirmed)
        // Only adopt the server's answer when nothing newer is waiting to be sent.
        if ((pendingPatches.current.get(userId) ?? 1) <= 1) setMemberRoles(userId, confirmed)
        showToast('Role updated successfully')
      } catch (err) {
        patchEpoch.current.set(userId, epoch + 1)
        setMemberRoles(userId, confirmedRoles.current.get(userId) ?? [])
        showToast(apiErrorMessage(err, 'Failed to update role. Please try again.'), 'error')
      } finally {
        pendingPatches.current.set(userId, (pendingPatches.current.get(userId) ?? 1) - 1)
      }
    }
    const previous = patchQueue.current.get(userId) ?? Promise.resolve()
    patchQueue.current.set(userId, previous.then(run))
  }

  function openRemoveConfirm(userId: string, name: string) {
    setRemoveConfirm({ userId, name })
    setRemoveError(null)
  }

  async function handleRemove() {
    if (!removeConfirm || !accessToken) return
    try {
      await apiDelete(
        `/api/v1/projects/${projectId}/members/${removeConfirm.userId}`,
        accessToken,
      )
      setMembers((prev) => prev.filter((m) => m.userId !== removeConfirm.userId))
      setRemoveConfirm(null)
    } catch (err) {
      setRemoveError(apiErrorMessage(err, 'Failed to remove member. Please try again.'))
    }
  }

  function openInviteModal() {
    setInviteEmail('')
    setInviteRoles(DEFAULT_INVITE_ROLES)
    setInviteError(null)
    setCreatedLink(null)
    setCopied(false)
    setInviteOpen(true)
  }

  async function handleInviteSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!accessToken || !inviteEmail.trim()) {
      setInviteError('Please enter an email address.')
      return
    }

    setInviteSubmitting(true)
    setInviteError(null)
    try {
      const invite = await apiPost<Invite>(
        `/api/v1/projects/${projectId}/invites`,
        { email: inviteEmail.trim(), roles: inviteRoles },
        accessToken,
      )
      if (invite.token) setCreatedLink(inviteLink(invite.token))
      await fetchInvites()
      showToast('Invitation sent')
    } catch (err) {
      setInviteError(apiErrorMessage(err, 'Failed to send invitation.'))
    } finally {
      setInviteSubmitting(false)
    }
  }

  function copyLink() {
    if (!createdLink) return
    navigator.clipboard.writeText(createdLink).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  async function handleCancelInvite(inviteId: string) {
    if (!accessToken) return
    try {
      await apiDelete(`/api/v1/projects/${projectId}/invites/${inviteId}`, accessToken)
      setInvites((prev) => prev.filter((i) => i.id !== inviteId))
    } catch (err) {
      showToast(apiErrorMessage(err, 'Failed to cancel invitation.'), 'error')
    }
  }

  const workspaceName = activeProject?.name ?? 'this workspace'

  return (
    <>
      <PageHeader
        title="Members & Roles"
        actions={
          isAdmin && (
            <Button onClick={openInviteModal} size="sm" className="max-md:min-h-11">
              Invite member
            </Button>
          )
        }
        breadcrumbs={settingsBreadcrumbs(projectId, 'settings-members')}
      />

      {membersLoading && (
        <p className="text-sm text-muted-foreground">Loading members…</p>
      )}

      {membersError && (
        <p className="text-sm text-destructive" role="alert">{membersError}</p>
      )}

      {!membersLoading && !membersError && (
        <Card>
          {members.length === 0 ? (
            <p className="text-sm text-muted-foreground p-4">No members yet.</p>
          ) : (
            <CardContent className="px-4">
              {members.map((member) => (
                <MemberRow
                  key={member.userId}
                  member={member}
                  isAdmin={isAdmin}
                  currentUserId={user?.id ?? ''}
                  onRoleChange={handleRoleChange}
                  onRemove={openRemoveConfirm}
                />
              ))}
            </CardContent>
          )}
        </Card>
      )}

      {isAdmin && invites.length > 0 && (
        <div className="mt-8">
          <h2 className="text-sm font-semibold text-foreground mb-3">Pending invitations</h2>
          <Card>
            <CardContent>
              {invites.map((invite) => (
                <div key={invite.id} className="flex items-center justify-between px-4 py-3">
                  <div className="min-w-0">
                    <p className="text-sm text-foreground truncate">{invite.email}</p>
                    <p className="text-xs text-muted-foreground">{roleLabel(memberRoles(invite))}</p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => handleCancelInvite(invite.id)}
                    className="text-destructive hover:text-destructive hover:bg-destructive/10"
                  >
                    Cancel
                  </Button>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      )}

      {/* Invite member modal */}
      <Modal
        open={inviteOpen}
        onOpenChange={(open) => { if (!open) setInviteOpen(false) }}
        title="Invite a member"
        description={`Invite someone to ${workspaceName} by email.`}
      >
        {createdLink ? (
          <div className="space-y-4">
            <p className="text-sm text-foreground">
              Invitation sent. Share this link so they can join:
            </p>
            <div className="flex items-center gap-2">
              <Input readOnly value={createdLink} className="flex-1 bg-muted font-mono text-xs" />
              <Button type="button" size="sm" variant="outline" onClick={copyLink}>
                {copied ? 'Copied!' : 'Copy'}
              </Button>
            </div>
            <div className="flex justify-end gap-3 pt-2">
              <Button type="button" variant="outline" onClick={() => { setCreatedLink(null); setInviteEmail('') }}>
                Invite another
              </Button>
              <Button type="button" onClick={() => setInviteOpen(false)}>
                Done
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleInviteSubmit} noValidate className="space-y-4">
            <div>
              <Label htmlFor="invite-email">
                Email <span className="text-destructive">*</span>
              </Label>
              <Input
                id="invite-email"
                type="email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="teammate@example.com"
              />
            </div>

            <div>
              <Label>Roles</Label>
              <RoleCheckboxes
                roles={inviteRoles}
                onChange={setInviteRoles}
                idPrefix="invite-role"
                hideAdmin
                showHints
                className="mt-1.5"
              />
            </div>

            {inviteError && (
              <p className="text-sm text-destructive" role="alert">
                {inviteError}
              </p>
            )}

            <div className="flex gap-3 pt-2">
              <Button type="submit" disabled={inviteSubmitting || !inviteEmail.trim()}>
                {inviteSubmitting ? 'Sending…' : 'Send invite'}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => setInviteOpen(false)}
                disabled={inviteSubmitting}
              >
                Cancel
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Remove confirm modal */}
      <Modal
        open={removeConfirm !== null}
        onOpenChange={(open) => { if (!open) setRemoveConfirm(null) }}
        title="Remove member"
      >
        <p className="text-sm text-foreground">
          Remove <strong>{removeConfirm?.name}</strong> from {workspaceName}?
        </p>
        {removeError && (
          <p className="mt-2 text-sm text-destructive" role="alert">{removeError}</p>
        )}
        <div className="flex gap-3 mt-4">
          <Button variant="destructive" onClick={handleRemove}>
            Remove
          </Button>
          <Button variant="outline" onClick={() => setRemoveConfirm(null)}>
            Cancel
          </Button>
        </div>
      </Modal>
    </>
  )
}
