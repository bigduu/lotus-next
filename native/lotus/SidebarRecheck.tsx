import { batch, effect, signal, Text, untracked, View } from "nsh"
import { Button, getKitLabels, IconButton } from "../lotus-kit"
import { text } from "./preferences"
import { shell } from "./locales/shell"
import type { SessionLifetime } from "./BambooSession"
import type { Listed } from "./SessionBatch"
import {
  recheckSidebar, sameSidebarRow, verifySidebarVersion, type SidebarCheck, type SidebarView,
} from "./SidebarReceipt"

interface Pending {
  key: number
  check: SidebarCheck
  connected(): boolean
  clearNotice(): void
}

// Checks belong to a connection, not the currently selected conversation.
// Never retain them in storage or carry them to a new login or host visit.
export function createSidebarChecks(host: {
  target(sid: string): SidebarView["target"]
  offPage(target: SidebarCheck["target"]): boolean
  view(sid: string): SidebarView
  peer(sid: string): SidebarView | undefined
  blocked(): boolean
}) {
  // Closing a notification must not turn an observed detail back into an
  // unobserved list row. Keep just the lifetime, scoped to this connection.
  const observed = new Map<string, { lifetime: SessionLifetime; connected(): boolean }>()
  function remember(id: string, { created, birth }: SessionLifetime, connected: () => boolean) {
    observed.set(id, { lifetime: { created, birth }, connected })
  }
  function previous(id: string, rows: Listed[]) {
    const seen = observed.get(id)
    if (!seen?.connected()) return
    const row = rows.find(item => item.id === id)
    if (row && row.created_at === seen.lifetime.created && row.root_mode_birth_token == null)
      return seen.lifetime
  }
  let key = 0
  const queue = signal<Pending[]>([]), reading = signal<{ item: Pending } | null>(null)
  function status(item: Pending) {
    if (!item.connected()) return "retired"
    const target = item.check.target
    if (sameSidebarRow(target, host.target(target.session))) return "ready"
    return host.offPage(target) ? "paused" : "retired"
  }
  const has = (sid: string) => queue().some(item => item.check.target.session === sid && status(item) !== "retired")
  effect(() => {
    const stale = queue().filter(item => status(item) === "retired")
    // A refresh may discard later pages. Invalidate the outstanding request,
    // even if paging restores the same row before its response arrives.
    const request = reading()
    if (request && status(request.item) !== "ready") reading.set(null)
    if (stale.length) untracked(() => batch(() => stale.forEach(dismiss)))
  })
  function add(check: SidebarCheck, view: SidebarView, clearNotice: () => void) {
    const item = { check, connected: view.connected, key: ++key, clearNotice }
    if (status(item) !== "retired" && !has(check.target.session)) {
      remember(check.target.session, check.target, view.connected)
      queue.update(items => [item, ...items])
    }
  }
  function dismiss(item: Pending) {
    if (!queue().includes(item)) return
    queue.update(items => items.filter(other => other !== item))
    if (reading()?.item === item) reading.set(null)
    if (item.key === key) item.clearNotice()
  }
  function forget(sid: string) {
    observed.delete(sid)
    const item = queue().find(entry => entry.check.target.session === sid)
    if (item) dismiss(item)
  }
  const checking = () => !!reading()
  const blocked = (item: Pending) => checking() || host.blocked() || status(item) !== "ready"
  async function verify(item: Pending) {
    if (!queue().includes(item) || blocked(item)) return
    const id = item.check.target.session, view = host.view(id), peer = host.peer(id)
    const request = { item }
    reading.set(request)
    try {
      const receipt = await recheckSidebar(item.check, view, peer)
      if (reading() !== request || !queue().includes(item) || status(item) !== "ready" || host.blocked() ||
        !!peer !== !!host.peer(id)) return
      verifySidebarVersion(receipt, view, peer)
      batch(() => {
        view.publish(receipt, true)
        peer?.publish(receipt, true)
        dismiss(item)
      })
    } catch {
      // An unavailable GET (including 403) or contradictory evidence cannot
      // settle the edit. A later check is always another explicit read.
    } finally {
      if (reading() === request) reading.set(null)
    }
  }
  function reset() {
    observed.clear()
    reading.set(null)
    queue.set([])
  }
  function next() {
    if (!checking() && queue().length > 1) queue.update(items => [...items.slice(1), items[0]])
  }
  return { previous, remember, has, add, verify, next, dismiss, forget, reset, queue, checking, blocked, status }
}

export function SidebarRecheck(props: { checks: ReturnType<typeof createSidebarChecks> }) {
  const state = props.checks
  return (
    <Each of={state.queue().slice(0, 1)} key={entry => entry.key}>
      {entry => {
        const row = () => entry().check.target
        return (
          <View class="mx-2 mt-2 gap-1 rounded-lg border border-border bg-card p-2">
            <View class="flex-row items-center gap-1">
              <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {row().title || row().session}
              </Text>
              <If when={state.queue().length > 1}>
                <Text class="text-xs text-muted-foreground">{state.queue().length}</Text>
                <IconButton id="sidebar-check-next" icon="next" label={shell("nextCheck")}
                  disabled={state.checking()} onPress={state.next} />
              </If>
              <IconButton id={"sidebar-dismiss-" + row().session} icon="close"
                label={text("dismiss_notification_d301bc12")} onPress={() => state.dismiss(entry())} />
            </View>
            <Text class="text-xs text-muted-foreground">
              {"title" in entry().check.edit ? shell("titleUnknown") : text("sidebar_session_pin_unknown")}
            </Text>
            <If when={state.status(entry()) === "paused"}>
              <Text class="text-xs text-muted-foreground">{shell("checkOffPage")}</Text>
            </If>
            <Button compact id={"sidebar-check-" + row().session}
              label={state.checking() ? getKitLabels().refreshing : text("check_again_a925d402")}
              disabled={state.blocked(entry())} onPress={() => void state.verify(entry())} />
          </View>
        )
      }}
    </Each>
  )
}
