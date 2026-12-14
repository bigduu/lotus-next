import { apiClient } from "./api"
import type { DiscussionGuest, DiscussionInvite, DiscussionPermissions } from "./discussionGuests"

export const DISCUSSIONS_FEATURE = "agent_discussions_v1"
export const DISCUSSION_MULTI_MENTIONS_FEATURE = "agent_discussion_multi_mentions_v1"
export const DISCUSSION_PARTICIPATION_FEATURE = "agent_discussion_participation_v1"
export const DISCUSSION_MANAGEMENT_FEATURE = "agent_discussion_management_v1"
export const DISCUSSION_ACTIVITY_FEATURE = "agent_discussion_activity_v1"

export interface DiscussionMember {
  id: string
  name: string
  role: string
  guest_kind?: "human" | "agent"
}

export interface DiscussionMentionRecipient {
  id: string
  name: string
  aliases: readonly string[]
}

export interface DiscussionSessionLink {
  member_id: string
  session_id: string
  session_birth: string
  auto_participate?: boolean
}

export interface DiscussionPlacement {
  project_id: string
  section_id: string | null
}

export type DiscussionOperation =
  | { action: "rename"; title: string }
  | { action: "move"; placement: DiscussionPlacement; project_revision: number }
  | { action: "archive" | "restore" }
  | { action: "delete"; confirm_title: string }

interface DiscussionTimes {
  // Older Hosts omit both fields. Existing groups may have no creation time.
  created_at?: string | null
  last_message_at?: string | null
}

export interface DiscussionBinding extends DiscussionTimes {
  last_sequence?: number
  revision?: number
  archived?: boolean
  placement?: DiscussionPlacement | null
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
  mentions?: string[]
}

export interface DiscussionMessage {
  sequence: number
  created_at: string
  author: DiscussionMember
  kind: "human" | "agent"
  post: DiscussionPost
  mention_name?: string
  mention_role?: string
  mention_members?: DiscussionMember[]
}

export interface DiscussionPage {
  group_id: string
  title: string
  members: DiscussionMember[]
  messages: DiscussionMessage[]
  last_sequence: number
}

export interface DiscussionActivity extends DiscussionTimes {
  group_id: string
  member_id: string
  last_sequence: number
  last_incoming_sequence: number
}

const groupPath = (id: string) => `discussions/${encodeURIComponent(id)}`
const memberPath = (id: string, memberId: string) => `${groupPath(id)}/members/${encodeURIComponent(memberId)}`

const guestPath = (id: string, memberId: string) =>
  groupPath(id) + "/guests/" + encodeURIComponent(memberId)

export function prepareDiscussionPost(text: string, recipients: string[], pending?: DiscussionPost): DiscussionPost {
  const mention = recipients.length === 1 ? recipients[0]! : null
  const mentions = recipients.length > 1 ? recipients : []
  const previous = pending?.mentions ?? []
  if (pending?.text === text && pending.mention === mention &&
      previous.length === mentions.length && previous.every((id, index) => id === mentions[index])) return pending
  return { operation_id: crypto.randomUUID(), text, mention, ...(mentions.length ? { mentions } : {}) }
}

export function discussionMentionRecipients(
  message: DiscussionMessage,
  members: readonly DiscussionMember[],
): DiscussionMentionRecipient[] {
  if (message.mention_members?.length) {
    return message.mention_members.map(({ id, name, role }) => ({ id, name, aliases: [name, role] }))
  }
  const find = (id: string) => members.find(member => member.id === id)
  if (message.post.mention) {
    const id = message.post.mention
    const name = message.mention_name ?? find(id)?.name
    return name ? [{ id, name, aliases: [message.mention_name ?? "", message.mention_role ?? ""] }] : []
  }
  // A current name can label a legacy ID, but it cannot confirm an inline mention in old text.
  return (message.post.mentions ?? []).flatMap(id => {
    const member = find(id)
    return member ? [{ id, name: member.name, aliases: [] }] : []
  })
}

export function discussionServerOrigin(): string {
  return new URL(apiClient.resolveUrl(""), window.location.href).origin
}

export const discussionsService = {
  archived: (signal?: AbortSignal) => apiClient.getOnce<DiscussionBinding[]>("discussions/archived", { signal }),
  manage: (binding: DiscussionBinding, operation: DiscussionOperation) =>
    apiClient.postOnce<DiscussionBinding | null>(groupPath(binding.group_id) + "/manage",
      { revision: binding.revision, operation }),
  inviteGuest: (id: string, permissions: DiscussionPermissions) =>
    apiClient.postOnce<DiscussionInvite>(groupPath(id) + "/guest-invites", { permissions }),
  guests: (id: string, signal: AbortSignal) =>
    apiClient.getOnce<DiscussionGuest[]>(groupPath(id) + "/guests", { signal }),
  updateGuest: (id: string, guest: string, role: string, permissions: DiscussionPermissions) =>
    apiClient.patch<DiscussionGuest>(guestPath(id, guest), { role, permissions }),
  revokeGuest: (id: string, guest: string) =>
    apiClient.deleteOnce<void>(guestPath(id, guest)),
  list: (signal?: AbortSignal) => apiClient.getOnce<DiscussionBinding[]>("discussions", { signal }),
  activity: (signal: AbortSignal) => apiClient.getOnce<DiscussionActivity[]>("discussions/activity", { signal }),
  create: (operation_id: string, title: string, settings: DiscussionSettings) =>
    apiClient.postOnce<DiscussionBinding>("discussions", { operation_id, title, settings }),
  addMember: (id: string, settings: DiscussionSettings) =>
    apiClient.postOnce<DiscussionBinding>(`${groupPath(id)}/members`, settings),
  updateMemberRole: (id: string, memberId: string, role: string, autoParticipate?: boolean) =>
    apiClient.patch<DiscussionBinding>(memberPath(id, memberId), { role, auto_participate: autoParticipate }),
  removeMember: (id: string, memberId: string) =>
    apiClient.deleteOnce<DiscussionBinding>(memberPath(id, memberId)),
  read: (id: string, after: number | undefined, signal: AbortSignal) =>
    apiClient.getOnce<DiscussionPage>(groupPath(id) + (after === undefined ? "" : `?after=${after}`), { signal }),
  post: (id: string, post: DiscussionPost, signal?: AbortSignal) =>
    apiClient.postOnce<DiscussionMessage>(`${groupPath(id)}/messages`, post, { signal }),
}
