import { guardedFetch } from "./Transport"
import {
  fits,
  participant,
  targets,
  validMember,
  validatePage,
  validateReceipt,
  type Guest,
  type Permissions,
  type Post,
  type RoomMessage,
  type RoomPage,
} from "./DiscussionService"
import { ensure } from "./ProjectService"

export type Membership = Guest & { group_id: string; title: string; multi_mentions?: boolean }
const groupId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const codePattern = /^[0-9a-f]{64}$/
const isLoopback = (host: string) => ["localhost", "127.0.0.1", "[::1]"].includes(host)

// Accept only links issued by Lotus. Validate before displaying the server, and keep
// the one-use secret in the fragment, never in the URL passed to the network.
export function invitation(raw: string) {
  const value = raw.trim()
  const match = /^(https?):\/\/([a-z0-9.-]+|\[[a-f0-9:]+\])(?::\d{1,5})?\/?\?discussion=guest#([^#]+)$/i.exec(value)
  if (!match || value.length > 768 || /[\s%]/.test(value)) return
  try {
    const url = new URL(value)
    if (
      !url.hostname ||
      url.hostname.toLowerCase() !== match[2].toLowerCase() ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname)))
    )
      return
    const params = new URLSearchParams(match[3])
    const group = params.get("room"),
      code = params.get("code")
    if (!group || !groupId.test(group) || !code || !codePattern.test(code) || [...params].length !== 2) return
    return { origin: url.origin, group: group.toLowerCase(), code }
  } catch {
    return
  }
}
export function validName(name: string) {
  return (
    !!name.trim() &&
    [...name.trim()].length <= 32 &&
    fits(name.trim(), 96) &&
    ![...name].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
}

export class GuestRefusal extends Error {
  constructor(readonly status: number) {
    super("Guest access failed")
  }
}

// One instance per join. No owner bootstrap, stored credentials, redirects, or retries.
export function guestService() {
  let token = "",
    endpoint = "",
    origin = "",
    group = "",
    member = ""
  let closed = false,
    active: AbortController | undefined,
    rights: Membership | undefined
  function dispose() {
    closed = true
    token = ""
    rights = undefined
    active?.abort()
  }
  async function request<T>(suffix: string, body?: object): Promise<T> {
    ensure(!closed && !active && endpoint && (suffix === "/join" ? !token : token))
    const controller = new AbortController()
    active = controller
    const timeout = setTimeout(() => controller.abort(), 12000)
    try {
      const response = await guardedFetch(endpoint + suffix, {
        method: body ? "POST" : "GET",
        headers: {
          Accept: "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      })
      if (!response.ok) {
        if (response.status === 401) dispose()
        if (response.status === 403) rights = undefined
        throw new GuestRefusal(response.status)
      }
      const result: T = await response.json()
      ensure(!closed && !controller.signal.aborted)
      return result
    } finally {
      clearTimeout(timeout)
      active = undefined
    }
  }
  function check(result: Membership) {
    ensure(
      result.group_id === group &&
        typeof result.title === "string" &&
        validMember(result.member) &&
        result.member.guest_kind === "human" &&
        participant(result.permissions) &&
        (!member || result.member.id === member),
    )
    return {
      group_id: group,
      member: result.member,
      title: result.title,
      permissions: result.permissions,
      multi_mentions: result.multi_mentions === true,
    }
  }
  async function join(raw: string, name: string) {
    const address = invitation(raw)
    ensure(address && validName(name) && !endpoint)
    origin = address.origin
    group = address.group
    endpoint = origin + "/api/guest/v1/discussions/" + group
    const result = await request<Membership & { token: string }>("/join", {
      code: address.code,
      name: name.trim(),
      kind: "human",
    })
    ensure(!closed && typeof result.token === "string" && /^bdg1_[0-9a-f]{64}$/i.test(result.token))
    rights = check(result)
    member = rights.member.id
    token = result.token
    return rights
  }
  async function membership() {
    const result = await request<Membership>("/membership")
    try {
      rights = check(result)
    } catch {
      // A changed identity cannot inherit history or drafts from the preceding membership.
      dispose()
      throw new GuestRefusal(401)
    }
    return rights
  }
  async function read(after?: number) {
    ensure(rights?.permissions.read && (after === undefined || (Number.isSafeInteger(after) && after >= 0)))
    const page = await request<RoomPage>(after === undefined ? "" : "?after=" + after)
    return validatePage(rights, page, after)
  }
  async function post(message: Post) {
    const ids = targets(message)
    ensure(
      rights?.permissions.post &&
        (!ids.length || rights.permissions.read) &&
        (ids.length <= 1 || rights.multi_mentions) &&
        !ids.includes(member),
    )
    validateReceipt(rights, message, await request<RoomMessage>("/messages", message))
  }
  async function invite(permissions: Permissions) {
    const allowed = rights?.permissions
    ensure(
      allowed?.invite &&
        participant(permissions) &&
        !permissions.invite &&
        (!permissions.read || allowed.read) &&
        (!permissions.post || allowed.post),
    )
    const result = await request<{ code: string; expires_at: string }>("/invites", { permissions })
    const expires = Date.parse(result.expires_at)
    ensure(typeof result.code === "string" && codePattern.test(result.code) && expires > Date.now())
    return { url: origin + "/?discussion=guest#room=" + group + "&code=" + result.code, expires }
  }
  return { dispose, join, membership, read, post, invite }
}
