import { apiGet, apiPost } from '@/lib/api'

export type ConversationRole = 'USER' | 'ASSISTANT'
export type ConversationMessageStatus = 'PENDING' | 'COMPLETED' | 'FAILED'

export interface ConversationResponse {
  id: string
  agentId: string
  agentName: string
  agentSlug: string
  channel: string
  title?: string
  createdAt: string
  lastMessageAt: string
}

export interface ConversationMessage {
  id: string
  role: ConversationRole
  content: string
  status: ConversationMessageStatus
  agentRunId?: string
  authorLabel?: string
  errorReason?: string
  createdAt: string
}

export interface PostMessageResponse {
  userMessage: ConversationMessage
  assistantMessage: ConversationMessage
}

const base = (projectId: string) => `/api/v1/projects/${projectId}/conversations`

export function createConversation(
  projectId: string,
  token: string,
  agentName?: string,
): Promise<ConversationResponse> {
  return apiPost<ConversationResponse>(base(projectId), agentName ? { agentName } : {}, token)
}

export function getConversation(
  projectId: string,
  conversationId: string,
  token: string,
): Promise<ConversationResponse> {
  return apiGet<ConversationResponse>(`${base(projectId)}/${conversationId}`, token)
}

/** Posts a message and waits for the agent's reply — the server holds the request up to ~90s, after
 *  which `assistantMessage` comes back PENDING and the caller polls {@link listMessages}. */
export function postMessage(
  projectId: string,
  conversationId: string,
  content: string,
  token: string,
): Promise<PostMessageResponse> {
  return apiPost<PostMessageResponse>(`${base(projectId)}/${conversationId}/messages`, { content }, token)
}

/** Messages oldest-first. Follows pagination so a long chat resumes whole. */
export async function listMessages(
  projectId: string,
  conversationId: string,
  token: string,
): Promise<ConversationMessage[]> {
  const out: ConversationMessage[] = []
  let cursor: string | undefined
  for (let i = 0; i < 20; i++) {
    const qs = new URLSearchParams({ limit: '200' })
    if (cursor) qs.set('cursor', cursor)
    const page = await apiGet<{ items: ConversationMessage[]; nextCursor?: string | null }>(
      `${base(projectId)}/${conversationId}/messages?${qs.toString()}`,
      token,
    )
    out.push(...page.items)
    if (!page.nextCursor) break
    cursor = page.nextCursor
  }
  return out
}
