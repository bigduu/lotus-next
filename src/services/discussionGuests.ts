import { apiClient, isApiError } from "./api"
import type { DiscussionMember, DiscussionMessage, DiscussionPage, DiscussionPost } from "./discussions"

export const DISCUSSION_GUESTS_FEATURE = "agent_discussion_guests_v1"

export interface DiscussionPermissions {
  read: boolean
  post: boolean
  invite: boolean
}

export interface DiscussionGuest {
  member: DiscussionMember
  permissions: DiscussionPermissions
}

export interface DiscussionMembership extends DiscussionGuest {
  group_id: string
  title: string
  multi_mentions?: boolean
}

export interface DiscussionInvite {
  code: string
  expires_at: string
  origin?: string | null
}

export interface GuestDiscussionAddress {
  group: string
  code: string | null
}

export class DiscussionGuestError extends Error {
  constructor(readonly status: number) {
    super("Discussion guest request failed")
  }
}

const groupPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const codePattern = /^[0-9a-f]{64}$/

export function readGuestDiscussionUrl(url: URL): GuestDiscussionAddress | null {
  const fragment = new URLSearchParams(url.hash.slice(1))
  const code = fragment.get("code")
  const group = code ? fragment.get("room") : url.searchParams.get("room")
  if (!group || !groupPattern.test(group) || (code && !codePattern.test(code))) return null
  return { group, code }
}

export function discussionInvitationUrl(origin: string, group: string, code: string): string {
  const url = new URL("/", origin)
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new DiscussionGuestError(403)
  }
  url.searchParams.set("discussion", "guest")
  url.hash = new URLSearchParams({ room: group, code }).toString()
  return url.href
}

async function request<T>(group: string, suffix: string, signal: AbortSignal, token?: string, body?: object) {
  try {
    return await apiClient.guestDiscussionOnce<T>(group, suffix, signal, token, body)
  } catch (error) {
    if (isApiError(error)) throw new DiscussionGuestError(error.status)
    throw error
  }
}

export const discussionGuestService = {
  join: (group: string, code: string, name: string, signal: AbortSignal) =>
    request<DiscussionMembership & { token: string }>(group, "/join", signal, undefined, { code, name, kind: "human" }),
  membership: (group: string, token: string, signal: AbortSignal) =>
    request<DiscussionMembership>(group, "/membership", signal, token),
  read: (group: string, token: string, after: number, signal: AbortSignal) =>
    request<DiscussionPage>(group, "?after=" + after, signal, token),
  post: (group: string, token: string, post: DiscussionPost, signal: AbortSignal) =>
    request<DiscussionMessage>(group, "/messages", signal, token, post),
  invite: (group: string, token: string, permissions: DiscussionPermissions, signal: AbortSignal) =>
    request<DiscussionInvite>(group, "/invites", signal, token, { permissions }),
}
