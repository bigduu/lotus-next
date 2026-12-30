import { cleanup, effect, signal } from "nsh"
import type { SessionItem } from "../BambooChat"
import type { Conversation } from "../conversation"
import { supervisorId } from "../ProjectService"
import { sendRequest } from "../Transport"
import { feature } from "./Service"

function identity(row?: SessionItem) {
  if (row?.id !== supervisorId || row.kind !== "root" || row.parent_session_id || row.project_id ||
      (row.root_session_id && row.root_session_id !== supervisorId) ||
      !row.created_at || !Number.isFinite(Date.parse(row.created_at))) return undefined
  return row.created_at
}

// An absent first-page entry is inconclusive. The detail route returns
// session metadata. Never use POST supervisor/default for discovery.
export function followupOwner(chat: Conversation) {
  const created = signal<string | undefined>(undefined)
  let previousBase = "", previousCapabilities: string[] | undefined
  effect(() => {
    const base = chat.base(), caps = chat.capabilities()
    if (base !== previousBase || caps !== previousCapabilities) created.set(undefined)
    previousBase = base
    previousCapabilities = caps
    if (!base || chat.connecting() || !chat.owner() || !caps.includes(feature)) {
      created.set(undefined)
      return
    }
    const list = chat.list(), row = list.find((s) => s.id === supervisorId)
    if (row || !(chat.total() > list.length)) {
      created.set(identity(row))
      return
    }
    // Preserve an already verified editor through a page-one refresh. The
    // actual account identity still changes immediately on reconnect.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    let active = true
    cleanup(() => {
      active = false
      clearTimeout(timer)
      controller.abort()
    })
    void sendRequest(base + "/api/v1/sessions/" + supervisorId, {
      signal: controller.signal, headers: { "Cache-Control": "no-store" },
    }).then(async (result) => result.ok ? (await result.json())?.session : undefined)
      .catch(() => undefined)
      .then((session) => {
        clearTimeout(timer)
        if (active && chat.base() === base && chat.capabilities() === caps) created.set(identity(session))
      })
  })
  return created
}
