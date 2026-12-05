import { apiClient } from "./api"

export const DISCUSSIONS_FEATURE = "agent_discussions_v1"

export interface DiscussionMember {
  id: string
  name: string
  role: string
}

export interface DiscussionSessionLink {
  member_id: string
  session_id: string
  session_birth: string
}

export interface DiscussionBinding {
  group_id: string
  title: string
  member: DiscussionMember
  local_members: DiscussionSessionLink[]
  can_add_members: boolean
  can_manage_members?: boolean
}

export interface DiscussionSettings {
  session_id: string
  name: string
  role: string
  wake_on_mention: boolean
}

export interface DiscussionPost {
  operation_id: string
  text: string
  mention: string | null
}

export interface DiscussionMessage {
  sequence: number
  created_at: string
  author: DiscussionMember
  kind: "human" | "agent"
  post: DiscussionPost
  mention_name?: string
}

interface DiscussionPage {
  group_id: string
  title: string
  members: DiscussionMember[]
  messages: DiscussionMessage[]
  last_sequence: number
}

const groupPath = (id: string) => `discussions/${encodeURIComponent(id)}`
const memberPath = (id: string, memberId: string) => `${groupPath(id)}/members/${encodeURIComponent(memberId)}`

export const discussionsService = {
  list: (signal?: AbortSignal) => apiClient.getOnce<DiscussionBinding[]>("discussions", { signal }),
  create: (operation_id: string, title: string, settings: DiscussionSettings) =>
    apiClient.postOnce<DiscussionBinding>("discussions", { operation_id, title, settings }),
  addMember: (id: string, settings: DiscussionSettings) =>
    apiClient.postOnce<DiscussionBinding>(`${groupPath(id)}/members`, settings),
  updateMemberRole: (id: string, memberId: string, role: string) =>
    apiClient.patch<DiscussionBinding>(memberPath(id, memberId), { role }),
  removeMember: (id: string, memberId: string) =>
    apiClient.deleteOnce<DiscussionBinding>(memberPath(id, memberId)),
  read: (id: string, after: number, signal: AbortSignal) =>
    apiClient.getOnce<DiscussionPage>(`${groupPath(id)}?after=${after}`, { signal }),
  post: (id: string, post: DiscussionPost) =>
    apiClient.postOnce<DiscussionMessage>(`${groupPath(id)}/messages`, post),
}
