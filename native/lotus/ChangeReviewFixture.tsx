import { mount, Scroll, signal, Text, View } from "nsh"
import { installTheme } from "../lotus-theme"
import { Button } from "../lotus-kit"
import type { Conversation } from "./conversation"
import { ChangeReview } from "./ChangeReview"
import { parseConversationHistory } from "./ConversationHistory"
import type { TranscriptRow } from "./messageProjection"

const patch = (n: number, file = "src/app.ts", suffix = "", partial = false): TranscriptRow => ({
  id: "message-" + n, role: "assistant", content: "", created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString(),
  tools: [{ id: "call-" + n, name: "Edit", result: JSON.stringify({
    file_path: file, operation: "Edit",
    diff: { unified: "-before\n+after-" + n + suffix, truncated: partial },
  }) }],
})

function Fixture() {
  const selected = signal("root"), birth = signal("one"), owner = signal(true)
  const rows = signal([patch(30)]), draft = signal(""), older = signal(true)
  const chat = {
    base: () => "http://127.0.0.1:19389", info: () => ({ workspace: "/studio", birth: birth(), created: birth() }),
    busy: () => false, connecting: () => false, loading: () => false, localText: () => false,
    selected, owner, rows, draft, truncated: older, lines: () => ({ window: { before: older() && "first" } }),
    async loadOlder() { older.set(false); rows.update((value) => [patch(1, "archive/older.ts"), ...value]) },
  } as unknown as Conversation
  return (
    <Scroll class="flex-1 bg-background">
      <View class="gap-2 p-3">
        <View class="flex-row flex-wrap gap-1">
          <Button compact id="switch-session" label="Root" onPress={() => selected.set("other")} />
          <Button compact id="replace" label="Birth" onPress={() => birth.set("two")} />
          <Button compact id="revoke" label="Limit" onPress={() => owner.set(false)} />
          <Button compact id="many-files" label="Files" onPress={() =>
            rows.set([...Array.from({ length: 8 }, (_, i) => patch(10 + i, "dir-" + i + "/app.ts")), patch(30)])} />
          <Button compact id="many-edits" label="Edits" onPress={() =>
            rows.set(Array.from({ length: 21 }, (_, i) => patch(10 + i)))} />
          <Button compact id="prepend" label="Earlier" onPress={() => rows.update((v) => [patch(1), ...v])} />
          <Button compact id="clipped" label="Long" onPress={() => {
            const tool = patch(30, "long.ts", "x".repeat(16000)).tools![0]
            const messages = [
              { id: "m", role: "assistant", created_at: "2026-01-01",
                tool_calls: [{ id: tool.id, function: { name: tool.name, arguments: "{}" } }] },
              { id: "t", role: "tool", tool_call_id: tool.id, content: tool.result },
            ]
            rows.set(parseConversationHistory({ base: "", session: "root" }, { session_id: "root", messages }).messages)
          }} />
          <Button compact id="amend" label="Amend" onPress={() => rows.update((v) => [patch(10, "src/app.ts", "b"), ...v.slice(1)])} />
        </View>
        <Text testID="review-draft">{draft()}</Text>
        <ChangeReview chat={chat} />
      </View>
    </Scroll>
  )
}
installTheme()
mount(Fixture)
