import { Button, TextField } from "../lotus-kit"
import { computed, mount, signal, Text, View } from "nsh"
import { Transcript, type InteractiveConversation } from "./ChatView"
import { readHistory } from "./ConversationHistory"
import { applyMessageHistory, emptyMessageTranscript, messageTranscriptToUi, prependHistory } from "./messageProjection"
import { blankActivity, projectActivity } from "./ChatActivity"
import { readSession } from "./BambooSession"

function Fixture() {
  const target = { base: "http://127.0.0.1:19321", session: "one" }
  const state = signal(emptyMessageTranscript()),
    refreshes = signal(0),
    selected = signal("one"),
    draft = signal(""),
    notice = signal("")
  const images = signal<{ id: string; name: string; type: string; base64: string; size: number }[]>([])
  const command = signal<{ id: number; text: string } | null>(null)
  const info = signal<unknown>(null),
    running = signal(false)
  const c = {
    base: () => target.base,
    selected,
    draft,
    command,
    showAutomation: signal(true),
    images: { items: images, replace: images.set, loading: () => false },
    notice,
    running,
    info,
    lines: state,
    rows: computed(() => messageTranscriptToUi(state())),
    busy: signal(false),
    connecting: () => false,
    loading: () => false,
    truncated: () => false,
    refreshList: () => {},
    select: selected.set,
    reloadSession: () => refreshes.update((n) => n + 1),
    refreshCurrent: () => refreshes.update((n) => n + 1),
    loadOlder: async () => {
      const before = state().window!.before!
      const page = await readHistory(target, before)
      state.update((old) => prependHistory(old, page, before))
    },
  } as unknown as InteractiveConversation
  async function init() {
    const snapshot = await readSession(target)
    const page = await readHistory(target)
    state.set(applyMessageHistory(state(), page, 0))
    running.set(snapshot.running)
    info.set({ ...snapshot, birth: "original", executionAllowed: true })
  }
  function event(type: string) {
    state.update((old) => ({
      ...old,
      activity: projectActivity("one", old.activity ?? blankActivity(), {
        ch: "agent.one",
        seq: 1,
        event: {
          type,
          parent_session_id: "one",
          child_session_id: "child",
          request_id: "request",
          tool_name: "untrusted",
          permission: "write",
          resource: "untrusted",
        },
      }),
    }))
  }
  void init().catch(() => notice.set("fixture error"))
  return (
    <View class="flex-1">
      <Text>{"refresh " + refreshes()}</Text>
      <Text>{notice()}</Text>
      <Text>{draft()}</Text>
      <TextField
        testID="guide-text"
        variant="unstyled"
        class="h-8"
        accessibilityLabel="消息"
        value={draft()}
        onChange={(e) => draft.set(e.value)}
      />
      <Button id="submit-command" label="提交命令" onPress={() => command.set({ id: 1, text: draft() })} />
      <Button
        id="attach"
        label="选择图片"
        onPress={() => images.set([{ id: "file", name: "test.png", type: "image/png", base64: "aGVsbG8=", size: 5 }])}
      />
      <Button id="fail" label="失败" onPress={() => info.set({ ...(info() as object), lastRunStatus: "error" })} />
      <Button
        id="interrupted"
        label="中断"
        onPress={() => info.set({ ...(info() as object), resumeInterrupted: true })}
      />
      <Text>{"images " + images().length}</Text>
      <View class="flex-row">
        <Button id="child-request" label="子任务请求" onPress={() => event("child_approval_requested")} />
        <Button
          id="child-change"
          label="子任务变化"
          onPress={() => setTimeout(() => event("child_approval_changed"), 900)}
        />
      </View>
      <Button id="leave" label="离开" onPress={() => selected.set("")} />
      <If when={selected() === "one"} else={<Text>{"selected " + selected()}</Text>}>
        <Transcript chat={c} />
      </If>
    </View>
  )
}
mount(Fixture)
