import { Button, TextField } from "../lotus-kit"
import { computed, host, keymap, mount, signal, Text, View } from "nsh"
import { Transcript, type InteractiveConversation } from "./ChatView"
import { readHistory } from "./ConversationHistory"
import {
  applyMessageChannelEvent,
  applyMessageHistory,
  emptyMessageTranscript,
  messageTranscriptToUi,
  prependHistory,
} from "./messageProjection"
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
    owner: () => true,
    draft,
    command,
    showAutomation: signal(true),
    images: { items: images, replace: images.set, loading: () => false },
    checkImages: async () => ({ current: () => selected() === target.session }),
    notice,
    running,
    info,
    lines: state,
    rows: computed(() => messageTranscriptToUi(state())),
    busy: signal(false),
    connecting: () => false,
    loading: signal(false),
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
  const parts: string[] | undefined = typeof host.params.parts === "string" ? JSON.parse(host.params.parts) : undefined
  if (parts) {
    keymap.bind({
      "mod+j": () => append(),
      "mod+k": () => {
        void readHistory(target).then(page => {
          state.set(applyMessageHistory(emptyMessageTranscript(), page, 0))
          refreshes.update(n => n + 1)
        })
      },
    }, { when: "always", overFocused: true })
  }
  function append() {
    const version = (state().liveVersion ?? 0) + 1
    const text = state().live[0]?.content ?? ""
    state.update((old) =>
      applyMessageChannelEvent(old, {
        type: "delta",
        version,
        message_id: "live",
        created_at: "2026-12-18T21:00:01Z",
        offset: new TextEncoder().encode(text).length,
        content: parts ? parts[version - 1] : typeof host.params.delta === "string" ? host.params.delta
          : "第 " + version + " 段\n\n~~~ts\nconst n = " + version + "\n~~~\n\n已完成 " + version + "\n\n",
      }),
    )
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
        <Button id="child-scope" label="更换范围" onPress={() => setTimeout(() => {
          info.set({ ...(info() as object), projectId: "replacement" })
        }, 900)} />
        <If when={(info() as { projectId?: string } | null)?.projectId === "replacement"}>
          <Text>scope replaced</Text>
        </If>
        <Button id="child-request" label="子任务请求" onPress={() => event("child_approval_requested")} />
        <Button id="next-delta" label="追加片段" onPress={append} />
        <Button
          id="child-change"
          label="子任务变化"
          onPress={() => setTimeout(() => event("child_approval_changed"), 900)}
        />
      </View>
      <View class="flex-row">
        <Button id="leave" label="离开" onPress={() => selected.set("")} />
        <Button id="replace-actor" label="换代" onPress={() => info.set({
          ...(info() as object), created: "2026-12-19T21:00:00Z",
        })} />
        <Button id="long-delta" label="长回复" onPress={() => {
          for (let i = 0; i < 12; i++) append()
        }} />
        <Button id="committed" label="重读历史" onPress={() => {
          c.loading.set(true)
          state.set(emptyMessageTranscript())
          selected.set("one")
          void init().finally(() => c.loading.set(false))
        }} />
      </View>
      <If when={selected() === "one"} else={<Text>{"selected " + selected()}</Text>}>
        <Transcript chat={c} />
      </If>
    </View>
  )
}
mount(Fixture)
