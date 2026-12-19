import { uiZhCn } from "../../src/shared/i18n/resources/ui-zh-CN"
import { cleanup, signal, Text, View } from "nsh"
import type { Conversation } from "./conversation"
import { changeHistory, historyTarget, sameTarget, type BatchItem } from "./SessionBatch"
import { readSession } from "./BambooSession"
import { checkOwner } from "./settingsCatalog"
import { Button, Modal } from "./ui"
import { text } from "./preferences"
import { settingsCard } from "./settingsStyle"

export type MaintenanceHost = {
  base: string
  disabled: boolean
  writing: (value: boolean) => void
}

export function CurrentSession(props: MaintenanceHost & { chat: Conversation }) {
  const { chat, base } = props
  const review = signal<BatchItem | null>(null)
  const message = signal("")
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
      message.set("")
    } catch {
      if (current()) message.set(text("conversation_clear_refresh_failed"))
    } finally {
      if (live) props.writing(false)
    }
  }
  async function confirm() {
    const item = review()
    if (!item || locked() || !sameTarget(item, target())) return
    review.set(null)
    message.set("")
    chat.busy.set(true)
    props.writing(true)
    const active = () => sameTarget(item, target())
    try {
      needsRefresh.set(true)
      if (!(await checkOwner(base)) || !active()) {
        if (current()) message.set(text("conversation_clear_state_unavailable"))
        return
      }
      const result = await changeHistory(item, "clear", active)
      if (!current()) return
      if (result === "saved" && active()) {
        needsRefresh.set(false)
        chat.reloadSession(item.session, true)
        message.set(text("conversation_clear_confirmed"))
        await chat.refreshList()
      } else if (result === "changed") message.set(text("conversation_clear_state_unavailable"))
      else message.set(text("conversation_clear_unknown"))
    } catch (e) {
      if (current()) {
        const safe = [
          "conversation_clear_authority_conflict",
          "conversation_clear_unknown",
          "conversation_clear_incompatible",
          "conversation_clear_unsupported",
          "conversation_clear_readback_failed",
        ] as const
        const code = safe.find((k) => e instanceof Error && e.message === uiZhCn[k])
        message.set(text(code ?? "conversation_clear_state_unavailable"))
      }
    } finally {
      chat.busy.set(false)
      if (live) props.writing(false)
    }
  }
  return (
    <View class={settingsCard + " gap-2 p-4"}>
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
          <Text class="text-xs text-muted-foreground">仅可清除已停止且无需确认的普通根会话。</Text>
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
    </View>
  )
}
