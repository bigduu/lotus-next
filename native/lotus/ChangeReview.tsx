import { Button, Card, TextField, typography } from "../lotus-kit"
import { computed, signal, Text, View } from "nsh"
import type { Conversation } from "./conversation"

interface Evidence {
  id: string
  result?: string
  failed?: boolean
  hidden?: boolean
}
export function changedFile(call: Evidence) {
  if (call.failed || call.hidden || !call.result || !call.result.trimStart().startsWith("{")) return null
  try {
    const data = JSON.parse(call.result)
    if (
      typeof data.file_path !== "string" ||
      !data.file_path ||
      typeof data.operation !== "string" ||
      typeof data.diff?.unified !== "string" ||
      !data.diff.unified
    )
      return null
    const lines = (data.diff.unified as string).split("\n")
    return {
      id: call.id,
      path: data.file_path as string,
      operation: data.operation as string,
      lines,
      partial: data.diff.truncated === true,
      plus: lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length,
      minus: lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length,
    }
  } catch {
    return null
  }
}
export function ChangeReview(p: { chat: Conversation }) {
  const file = signal(""),
    comment = signal("")
  const items = computed(() =>
    p.chat.rows().flatMap((m) =>
      ((m as { tools?: Evidence[] }).tools ?? []).flatMap((t) => {
        const change = changedFile(t)
        return change ? [{ ...change, id: m.id + "-" + t.id }] : []
      }),
    ),
  )
  return (
    <View class="gap-3">
      <Text class={typography.subtitle}>{"文件更改  ·  " + items().length}</Text>
      <If when={!items().length}>
        <Text class={typography.muted}>已加载的消息中暂无文件变更。</Text>
      </If>
      <If when={p.chat.truncated()}>
        <Text class={typography.muted}>加载更早的记录后可查看之前的更改。</Text>
      </If>
      <Each of={items()} key={(item) => item.id}>
        {(item) => (
          <Card variant="panel">
            <View
              role="button"
              focusable
              testID={"review-" + item().id}
              class="flex-row items-center gap-2"
              onPress={() => {
                file.set(file() === item().id ? "" : item().id)
                comment.set("")
              }}
            >
              <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{item().path}</Text>
              <Text class="text-xs text-green-600">{"+" + item().plus}</Text>
              <Text class="text-xs text-red-500">{"−" + item().minus}</Text>
            </View>
            <If when={file() === item().id}>
              <Text class={typography.muted}>{item().operation + (item().partial ? "  ·  差异已截断" : "")}</Text>
              <View class="overflow-hidden rounded-lg bg-muted">
                <Each of={item().lines}>
                  {(line) => (
                    <Text
                      class={
                        line().startsWith("+")
                          ? "bg-green-500/10 px-2 font-mono text-xs text-green-600"
                          : line().startsWith("-")
                            ? "bg-red-500/10 px-2 font-mono text-xs text-red-500"
                            : "px-2 font-mono text-xs text-foreground"
                      }
                    >
                      {line() || " "}
                    </Text>
                  )}
                </Each>
              </View>
              <TextField
                variant="textarea"
                placeholder="审查备注…"
                class="h-16 p-2"
                value={comment()}
                onChange={(e) => comment.set(e.value)}
              />
              <Button
                id="review-comment"
                compact
                label="添加到草稿"
                disabled={!comment().trim() || p.chat.busy()}
                onPress={() => {
                  p.chat.draft.update((v) => v + (v ? "\n" : "") + item().path + "\n" + comment().trim() + "\n")
                  comment.set("")
                }}
              />
            </If>
          </Card>
        )}
      </Each>
    </View>
  )
}
