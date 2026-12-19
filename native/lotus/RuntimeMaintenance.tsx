import { Button, Card, Modal } from "../lotus-kit"
import { cleanup, signal, Text, View } from "nsh"
import type { Conversation } from "./conversation"
import { changeHistory, historyTarget, sameTarget, type BatchItem } from "./SessionBatch"
import { readSession, SessionClearError } from "./BambooSession"
import { checkOwner } from "./settingsCatalog"
import { localize, text, type LabelKey } from "./preferences"

export type MaintenanceHost = {
  base: string
  disabled: boolean
  writing: (value: boolean) => void
}

export function CurrentSession(props: MaintenanceHost & { chat: Conversation }) {
  const { chat, base } = props
  const review = signal<BatchItem | null>(null)
  const notice = signal<LabelKey | null>(null)
  const message = () => {
    const key = notice()
    return key ? text(key) : ""
  }
  const needsRefresh = signal(false)
  let live = true
  cleanup(() => {
    live = false
  })
  const current = () => live && props.base === base && chat.base() === base && !chat.connecting() && !chat.peerLocked()
  function target() {
    const info = chat.info()
    if (
      !current() ||
      !info?.editable ||
      !info.birth ||
      info.mode !== "standard" ||
      chat.running() ||
      chat.loading() ||
      chat.localText()
    )
      return null
    const entries = chat.list().filter((s) => s.id === chat.selected())
    if (entries.length !== 1 || entries[0].is_running !== false || entries[0].thinking_mode === "ultra") return null
    const item = historyTarget(base, entries[0], info.birth)
    if (!item || item.created !== info.created || item.title !== info.title || (item.project ?? "") !== info.projectId)
      return null
    return item
  }
  const locked = () => props.disabled || chat.busy() || needsRefresh()
  async function refresh() {
    if (!current() || props.disabled || chat.busy()) return
    const item = target()
    if (!item) return
    props.writing(true)
    try {
      if (!(await checkOwner(base)) || !sameTarget(item, target())) throw Error()
      const fresh = await readSession(item)
      if (
        !sameTarget(item, target()) ||
        fresh.birth !== item.birth ||
        fresh.created !== item.created ||
        fresh.projectId !== (item.project ?? "") ||
        fresh.mode !== "standard"
      )
        throw Error()
      chat.refreshCurrent()
      needsRefresh.set(false)
      notice.set(null)
    } catch {
      if (current()) notice.set("conversation_clear_refresh_failed")
    } finally {
      if (live) props.writing(false)
    }
  }
  async function confirm() {
    const item = review()
    if (!item || locked() || !sameTarget(item, target())) return
    review.set(null)
    notice.set(null)
    chat.busy.set(true)
    props.writing(true)
    const active = () => sameTarget(item, target())
    try {
      needsRefresh.set(true)
      if (!(await checkOwner(base)) || !active()) {
        if (current()) notice.set("conversation_clear_state_unavailable")
        return
      }
      const result = await changeHistory(item, "clear", active)
      if (!current()) return
      if (result === "saved" && active()) {
        needsRefresh.set(false)
        chat.reloadSession(item.session, true)
        notice.set("conversation_clear_confirmed")
        await chat.refreshList()
      } else if (result === "changed") notice.set("conversation_clear_state_unavailable")
      else notice.set("conversation_clear_unknown")
    } catch (e) {
      if (current()) notice.set(e instanceof SessionClearError ? e.code : "conversation_clear_state_unavailable")
    } finally {
      chat.busy.set(false)
      if (live) props.writing(false)
    }
  }
  return (
    <Card gap={2}>
      <Text class="text-sm font-medium text-foreground">{text("session_maintenance_6ce8056e")}</Text>
      <If
        when={!!chat.selected()}
        else={<Text class="text-sm text-muted-foreground">{text("no_active_session_d3a91aa2")}</Text>}
      >
        <View class="flex-row items-center gap-2">
          <View class="min-w-0 flex-1 gap-1">
            <Text class="truncate text-sm text-foreground">{chat.info()?.title || chat.selected()}</Text>
            <Text class="truncate text-xs text-muted-foreground">
              {text("current_session_9800a458") + " · " + chat.selected()}
            </Text>
          </View>
          <Button
            id="system-clear-current"
            compact
            label={text("conversation_clear_action")}
            disabled={locked() || !target()}
            onPress={() => review.set(target())}
          />
        </View>
        <If when={!target() && !message()}>
          <Text class="text-xs text-muted-foreground">
            {localize(
              "仅可清除已停止且无需确认的普通根会话。",
              "Only stopped standard root sessions with no pending requests can be cleared.",
              "只能清除已停止且沒有待確認請求的標準主會話。",
              "停止済みで確認待ちのない標準のルートセッションのみ消去できます。",
              "Seules les sessions racines standard arrêtées sans demande en attente peuvent être effacées.",
              "केवल रुके हुए मानक मूल सत्र हटाए जा सकते हैं जिनमें कोई अनुरोध लंबित नहीं है।",
            )}
          </Text>
        </If>
      </If>
      <If when={!!message()}>
        <Text testID="system-clear-notice" class="text-sm text-muted-foreground">
          {message()}
        </Text>
      </If>
      <If when={needsRefresh() && !!message()}>
        <View class="flex-row">
          <Button
            compact
            id="system-refresh-current"
            label={text("conversation_clear_refresh")}
            disabled={chat.busy() || props.disabled || !target()}
            onPress={() => void refresh()}
          />
        </View>
      </If>
      <If when={!!review()}>
        <Modal
          title={text("conversation_clear_title")}
          action={text("conversation_clear_action")}
          danger
          compact
          subject={(review()?.title || "") + " · " + review()?.session + "\n" + base}
          description={text("conversation_clear_impact")}
          detail={text("conversation_clear_limits")}
          cancel={() => review.set(null)}
          confirm={() => void confirm()}
          disabled={locked() || !sameTarget(review(), target())}
        />
      </If>
    </Card>
  )
}
