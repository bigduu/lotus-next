import { Button, Card, DiffViewer, focusRing, Icon, PaneHeading, TextField, typography } from "../lotus-kit"
import { computed, signal, Text, View } from "nsh"
import type { Conversation } from "./conversation"
import { changedFile, loadEdits, type Edit } from "./ReviewSources"
import { withPanel } from "./WorkbenchParts"
import { localize, text } from "./preferences"
export { changedFile } from "./ReviewSources"

export function ChangeReview(p: { chat: Conversation }) {
  const io = withPanel(p.chat),
    file = signal(""),
    comment = signal(""),
    children = signal<Edit[]>([]),
    partial = signal(false)
  const reviewed = signal(new Map<string, string>()),
    composing = signal(false)
  const refresh = () =>
    io.run(async () => {
      children.set([])
      partial.set(false)
      const result = await loadEdits(io)
      if (io.alive()) {
        children.set(result.edits)
        partial.set(result.incomplete)
      }
    })
  void refresh()
  const items = computed(() => [
    ...p.chat.rows().flatMap((m, i) =>
      (m.tools ?? []).flatMap((t) => {
        const change = changedFile(t)
        return change
          ? [
              {
                ...change,
                id: JSON.stringify(["root", m.id, i, t.id]),
                source: localize(
                  "主会话",
                  "Main session",
                  "主會話",
                  "メインセッション",
                  "Session principale",
                  "मुख्य सत्र",
                ),
                workspace: p.chat.info()?.workspace || "",
              },
            ]
          : []
      }),
    ),
    ...children(),
  ])
  const signature = (item: Edit) => JSON.stringify([item.workspace, item.path, item.lines])
  const checked = (item: Edit) => !item.partial && reviewed().get(item.id) === signature(item)
  function toggle(item: Edit) {
    if (item.partial) return
    const map = new Map(reviewed())
    if (checked(item)) map.delete(item.id)
    else map.set(item.id, signature(item))
    reviewed.set(map)
  }
  function discuss(item: Edit) {
    if (p.chat.busy() || !io.alive() || !comment().trim()) return
    const label = [item.source, item.workspace, item.path].filter(Boolean).join("  ·  ")
    p.chat.draft.update((v) => v + (v ? "\n" : "") + label + "\n" + comment().trim() + "\n")
    comment.set("")
    composing.set(false)
  }
  return (
    <View class="gap-3">
      <PaneHeading
        label={
          text("file_changes_4d016b2f") +
          "   ·   " +
          text("review_seen") +
          " " +
          items().filter(checked).length +
          " / " +
          items().length
        }
        refresh={() => void refresh()}
        pending={io.pending()}
        error={io.error() ? text("review_subagent_changes_unavailable") : ""}
      />
      <If when={partial()}>
        <Text class={typography.muted}>{text("review_subagent_changes_truncated")}</Text>
      </If>
      <If when={!items().length && !io.pending() && !io.error()}>
        <Text class={typography.muted}>{text("this_session_has_no_file_changes_to_review_yet_062e5342")}</Text>
      </If>
      <If when={p.chat.truncated()}>
        <Text class={typography.muted}>
          {localize(
            "加载更早的记录后可查看之前的更改。",
            "Load earlier messages to see additional changes.",
            "載入較早的記錄後即可檢視先前的變更。",
            "以前のメッセージを読み込むと、過去の変更も確認できます。",
            "Chargez les messages précédents pour voir les modifications antérieures.",
            "पिछले बदलाव देखने के लिए पुराने संदेश लोड करें।",
          )}
        </Text>
      </If>
      <Each of={items()} key={(item) => item.id}>
        {(item) => (
          <Card variant="panel">
            <View
              role="button"
              focusable
              accessible
              accessibilityLabel={item().path}
              accessibilityState={{ expanded: file() === item().id }}
              focusVisibleStyle={focusRing()}
              testID={"review-" + item().id}
              class="min-h-8 flex-row items-center gap-2"
              onPress={() => {
                file.set(file() === item().id ? "" : item().id)
                comment.set("")
                composing.set(false)
              }}
            >
              <Icon name={checked(item()) ? "check" : "edit"} size={15} />
              <Text class="min-w-0 flex-1 truncate font-mono text-sm text-foreground">{item().path}</Text>
              <If when={item().partial}>
                <Text class={typography.muted}>{text("truncated_4fb9aa6e")}</Text>
              </If>
              <Text class="text-xs text-green-600">{"+" + item().plus}</Text>
              <Text class="text-xs text-red-500">{"−" + item().minus}</Text>
              <Icon name={file() === item().id ? "down" : "next"} size={14} />
            </View>
            <If when={file() === item().id}>
              <Text class={typography.muted}>
                {[item().source, item().workspace, item().operation].filter(Boolean).join("  ·  ")}
              </Text>
              <DiffViewer id="review-diff" lines={item().lines} />
              <View class="flex-row flex-wrap items-center justify-between gap-2">
                <Button
                  compact
                  id="review-discuss"
                  label={text(composing() ? "cancel_2cd0f3be" : "review_discuss")}
                  onPress={() => composing.update((v) => !v)}
                />
                <If when={!item().partial}>
                  <Button
                    compact
                    id="mark-reviewed"
                    label={text(checked(item()) ? "review_seen" : "review_mark")}
                    onPress={() => toggle(item())}
                  />
                </If>
              </View>
              <If when={composing()}>
                <TextField
                  testID="review-note"
                  variant="textarea"
                  placeholder={localize(
                    "审查备注…",
                    "Review note…",
                    "檢閱備註…",
                    "レビューのメモ…",
                    "Note de révision…",
                    "समीक्षा टिप्पणी…",
                  )}
                  class="h-16 p-2"
                  value={comment()}
                  onChange={(e) => comment.set(e.value)}
                />
                <View class="flex-row justify-end">
                  <Button
                    id="review-comment"
                    compact
                    label={localize(
                      "添加到草稿",
                      "Add to draft",
                      "加入草稿",
                      "下書きに追加",
                      "Ajouter au brouillon",
                      "ड्राफ़्ट में जोड़ें",
                    )}
                    disabled={!comment().trim() || p.chat.busy()}
                    onPress={() => discuss(item())}
                  />
                </View>
              </If>
            </If>
          </Card>
        )}
      </Each>
    </View>
  )
}
