import { computed, signal, Text, View } from "nsh"
import { Button, IconButton, SelectField, typography } from "../lotus-kit"
import { BambooResponseError } from "./BambooSession"
import type { Conversation } from "./conversation"
import { localize as l, text } from "./preferences"
import { childLimit, earlierEdits, loadEdits, rootEditsClipped, type Descendants } from "./ReviewSources"
import { pageOf, safeName } from "./ReviewFiles"
import { withPanel } from "./WorkbenchParts"

export function Pager(p: {
  id: "edits" | "files"
  start: number
  size: number
  count: number
  jump: (offset: number) => void
}) {
  const last = () => pageOf(p.count - 1, p.size), edits = p.id === "edits"
  return (
    <If when={p.count > p.size}>
      <View class="flex-row flex-wrap items-center justify-between gap-1">
        <Text testID={p.id + "-page"} class={typography.muted}>
          {p.start + 1 + "–" + Math.min(p.start + p.size, p.count) + " / " + p.count}
        </Text>
        <View class="flex-row flex-wrap items-center">
          <Button id={p.id + "-first"} compact label={text(edits ? "review_oldest_changes" : "review_first_page")}
            disabled={!p.start} onPress={() => p.jump(0)} />
          <IconButton id={p.id + "-prev"} icon="back" label={text("subagent_previous_page")}
            disabled={!p.start} onPress={() => p.jump(p.start - p.size)} />
          <IconButton id={p.id + "-next"} icon="next" label={text("subagent_next_page")}
            disabled={p.start >= last()} onPress={() => p.jump(p.start + p.size)} />
          <Button id={p.id + "-last"} compact label={text(edits ? "review_latest_changes" : "review_last_page")}
            disabled={p.start >= last()} onPress={() => p.jump(last())} />
        </View>
      </View>
    </If>
  )
}

export const mainLabel = () =>
  l("主会话", "Main session", "主會話", "メインセッション", "Session principale", "मुख्य सत्र")
const childLabel = () =>
  l("读取子代理变更", "Load subagent changes", "讀取子代理變更", "子エージェントの変更を読む",
    "Charger les changements des sous-agents", "उप-एजेंट के बदलाव लोड करें")
const moreLabel = () =>
  l("读取下一批", "Load next batch", "讀取下一批", "続きを読み込む", "Charger la suite", "अगला समूह लोड करें")

export function reviewSources(chat: Conversation, current: () => boolean, forget: (actor?: string) => void) {
  const io = withPanel(chat)
  const children = signal<Descendants | undefined>(undefined)
  const main = signal(false), selected = signal("")
  const canRead = () => current() && io.alive() && !!chat.info() && !chat.connecting() && !chat.localText()
  const permitted = () => canRead() && chat.owner()
  const reader = { ...io, alive: permitted, forget }
  const histories = () => children()?.histories ?? []
  const hasMore = () => histories().length < (children()?.total ?? 0)
  const older = computed(() => histories().filter((h) => !!h.window?.before))
  const chosen = () => older().find((h) => h.child.id === selected()) ?? older()[0]
  const incomplete = computed(() =>
    chat.truncated() || !children() || hasMore() || histories().some((h) => h.incomplete) || rootEditsClipped(chat.rows()))
  const error = () => !io.error() ? "" : text(main() ? "load_earlier_messages_failed" : "review_subagent_changes_unavailable")
  async function request(action: "root" | "reload" | "next" | "older") {
    if (!canRead() || (action !== "root" && !permitted())) return
    await io.run(async () => {
      main.set(action === "root")
      if (action === "root") {
        await chat.loadOlder()
        return
      }
      try {
        const before = children()
        if (action === "older") {
          const item = chosen()
          if (!before || !item) return
          const earlier = await earlierEdits(reader, item)
          if (permitted()) children.set({ ...before, histories: before.histories.map((h) => h === item ? earlier : h) })
        } else {
          const result = await loadEdits(reader, action === "next" ? before : undefined)
          if (permitted()) children.set(result)
        }
      } catch (error) {
        if (io.alive() && (action === "reload" || (error instanceof BambooResponseError && [401, 403, 404].includes(error.status))))
          children.set(undefined)
        throw error
      }
    })
  }
  return { chat, children, histories, older, chosen, selected, request, hasMore, incomplete, error, canRead, permitted, pending: io.pending }
}

export function Coverage(p: { sources: ReturnType<typeof reviewSources> }) {
  const s = p.sources
  return (
    <>
      <If when={s.incomplete()}>
        <Text testID="review-incomplete" class={typography.muted}>{text("inspector_partial_changes")}</Text>
      </If>
      <If when={!s.permitted()}>
        <Text class={typography.muted}>{text("review_subagent_changes_unavailable")}</Text>
      </If>
      <If when={s.chat.truncated()}>
        <If when={!!s.chat.lines().window?.before} else={<Text class={typography.muted}>{mainLabel() + " · " + text("truncated_4fb9aa6e")}</Text>}>
          <Button id="review-older" compact label={text("load_earlier_messages")}
            disabled={!s.canRead() || s.pending() || s.chat.loading()} onPress={() => void s.request("root")} />
        </If>
      </If>
      <If when={s.permitted()}>
        <View class="flex-row flex-wrap items-center gap-2">
          <If when={!!s.children()} else={
            <Button id="review-children" compact label={childLabel()} disabled={s.pending()} onPress={() => void s.request("reload")} />
          }>
            <Text class={typography.muted}>
              {text("conversation_agents") + " " + s.histories().length + " / " + (s.children()?.total ?? 0)}
            </Text>
            <If when={s.hasMore() && s.histories().length < childLimit}>
              <Button id="review-more" compact label={moreLabel()} disabled={s.pending()} onPress={() => void s.request("next")} />
            </If>
          </If>
        </View>
        <If when={s.histories().some((h) => h.failed)}>
          <Text class={typography.muted}>{text("review_subagent_changes_unavailable")}</Text>
        </If>
        <If when={s.histories().some((h) => h.incomplete && !h.failed)}>
          <Text class={typography.muted}>{text("review_subagent_changes_truncated")}</Text>
        </If>
        <If when={s.older().length > 0}>
          <SelectField id="review-history-actor" label={text("conversation_agents")} value={s.chosen()?.child.id ?? ""}
            options={s.older().map(({ child }) => ({ value: child.id, label: safeName((child.title || child.id) + " · " + child.id) }))}
            onChange={s.selected.set} />
          <Button id="review-history-older" compact label={text("load_earlier_sources")} disabled={s.pending()}
            onPress={() => void s.request("older")} />
        </If>
      </If>
    </>
  )
}
