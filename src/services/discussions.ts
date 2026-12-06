import { apiClient } from "./api"
import type { DiscussionGuest, DiscussionInvite, DiscussionPermissions } from "./discussionGuests"

export const DISCUSSIONS_FEATURE = "agent_discussions_v1"
export const DISCUSSION_PARTICIPATION_FEATURE = "agent_discussion_participation_v1"

export interface DiscussionMember {
  id: string
  name: string
  role: string
  guest_kind?: "human" | "agent"
}

export interface DiscussionSessionLink {
  member_id: string
  session_id: string
  session_birth: string
  auto_participate?: boolean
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
  auto_participate?: boolean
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

export interface DiscussionPage {
  group_id: string
  title: string
  members: DiscussionMember[]
  messages: DiscussionMessage[]
  last_sequence: number
}

const groupPath = (id: string) => `discussions/${encodeURIComponent(id)}`
const memberPath = (id: string, memberId: string) => `${groupPath(id)}/members/${encodeURIComponent(memberId)}`

const guestPath = (id: string, memberId: string) =>
  groupPath(id) + "/guests/" + encodeURIComponent(memberId)

export function discussionServerOrigin(): string {
  return new URL(apiClient.resolveUrl(""), window.location.href).origin
}

export const discussionsService = {
  inviteGuest: (id: string, permissions: DiscussionPermissions) =>
    apiClient.postOnce<DiscussionInvite>(groupPath(id) + "/guest-invites", { permissions }),
  guests: (id: string, signal: AbortSignal) =>
    apiClient.getOnce<DiscussionGuest[]>(groupPath(id) + "/guests", { signal }),
  updateGuest: (id: string, guest: string, role: string, permissions: DiscussionPermissions) =>
    apiClient.patch<DiscussionGuest>(guestPath(id, guest), { role, permissions }),
  revokeGuest: (id: string, guest: string) =>
    apiClient.deleteOnce<void>(guestPath(id, guest)),
  list: (signal?: AbortSignal) => apiClient.getOnce<DiscussionBinding[]>("discussions", { signal }),
  create: (operation_id: string, title: string, settings: DiscussionSettings) =>
    apiClient.postOnce<DiscussionBinding>("discussions", { operation_id, title, settings }),
  addMember: (id: string, settings: DiscussionSettings) =>
    apiClient.postOnce<DiscussionBinding>(`${groupPath(id)}/members`, settings),
  updateMemberRole: (id: string, memberId: string, role: string, autoParticipate?: boolean) =>
    apiClient.patch<DiscussionBinding>(memberPath(id, memberId), { role, auto_participate: autoParticipate }),
  removeMember: (id: string, memberId: string) =>
    apiClient.deleteOnce<DiscussionBinding>(memberPath(id, memberId)),
  read: (id: string, after: number, signal: AbortSignal) =>
    apiClient.getOnce<DiscussionPage>(`${groupPath(id)}?after=${after}`, { signal }),
  post: (id: string, post: DiscussionPost) =>
    apiClient.postOnce<DiscussionMessage>(`${groupPath(id)}/messages`, post),
}
