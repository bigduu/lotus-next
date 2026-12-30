import { batch, cleanup, effect, signal, untracked } from "nsh"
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
export function followupOwner(chat: Conversation, currentAccount: () => boolean, dirty: () => boolean) {
  const created = signal<string | undefined>(undefined)
  const interrupted = signal<"retry" | "checking" | undefined>(undefined)
  const refresh = signal(0)
  let pending = false
  function publish(value?: string) {
    batch(() => {
      created.set(value)
      interrupted.set(undefined)
    })
  }
  // A temporary failure only preserves an existing editor, never an entry
  // point, a new login or permission to send using the last known identity.
  effect(() => {
    if (interrupted() && chat.panel() !== "followups") publish()
  })
  let previousBase = "", previousCapabilities: string[] | undefined
  effect(() => {
    const base = chat.base(), caps = chat.capabilities()
    if (base !== previousBase || caps !== previousCapabilities) publish()
    previousBase = base
    previousCapabilities = caps
    if (!currentAccount() || !base || chat.connecting() || !chat.owner() || !caps.includes(feature)) {
      publish()
      return
    }
    const list = chat.list(), row = list.find((s) => s.id === supervisorId)
    if (row || !(chat.total() > list.length)) {
      publish(identity(row))
      return
    }
    // Preserve an already verified editor through a page-one refresh. The
    // actual account identity still changes immediately on reconnect.
    refresh()
    pending = true
    if (untracked(interrupted)) interrupted.set("checking")
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    let active = true
    cleanup(() => {
      active = false
      pending = false
      clearTimeout(timer)
      controller.abort()
    })
    async function read() {
      const result = await sendRequest(base + "/api/v1/sessions/" + supervisorId, {
        signal: controller.signal, headers: { "Cache-Control": "no-store" },
      }).catch(() => undefined)
      const session = result?.ok ? (await result.json().catch(() => undefined))?.session : undefined
      clearTimeout(timer)
      if (!active || !currentAccount() || chat.base() !== base || chat.capabilities() !== caps) return
      pending = false
      const temporary = !result || result.status === 408 || result.status === 429 || result.status >= 500
      if (temporary && created() && chat.panel() === "followups" && dirty()) interrupted.set("retry")
      else publish(identity(session))
    }
    void read()
  })
  return {
    created, interrupted,
    verified: () => !pending && !interrupted() && !!created(),
    retry: () => { if (interrupted() === "retry") refresh.update(n => n + 1) },
  }
}
