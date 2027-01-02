import { cleanup, host, mount, Scroll, signal, Text, View, type ViewRef } from "nsh"
import type { Conversation } from "./conversation"
import type { TranscriptRow } from "./messageProjection"
import { createTranscriptScroll, rowKey } from "./transcriptScroll"

// Leaving the chat for Settings unmounts its views while the conversation
// and its message channel stay alive. Hold one measurement across a commit.
const scenario = host.params.scenario
const row = (id: string, historyIndex?: number): TranscriptRow =>
  ({ role: "assistant", id, historyIndex, content: id, created_at: "now" })
const shown = signal(true), rows = signal([row("first", 0), row("reply")])
const created = signal("old"), notice = signal(""), waiting = signal(false), reads = signal(0)
const searchJump = signal<ReturnType<Conversation["searchJump"]>>(null)
let release!: () => void
const gate = new Promise<void>(resume => { release = resume })
const chat = {
  base: () => "fixture", selected: () => "one", info: () => ({ birth: "birth", created: created() }),
  rows, loading: () => false, notice, searchJump,
  lines: () => ({ window: { start: 0, before: null, ids: rows().filter(r => r.historyIndex !== undefined).map(r => r.id) } }),
} as unknown as Conversation

function publish() {
  if (scenario === "replacement") created.set("new")
  rows.set([row("first", 0), row("insert", 1), row("reply", 2), row(scenario === "duplicate" ? "reply" : "last", 3)])
}

function Pane() {
  const pane = createTranscriptScroll(chat)
  function Item(p: { row: TranscriptRow }) {
    const key = rowKey(p.row)
    let anchor: ViewRef
    cleanup(() => pane.forget(key, anchor))
    const height = p.row.id === "first" ? 180 : p.row.id === "insert" ? 230 : 1100
    return (
      <View testID={"row-" + (p.row.historyIndex ?? "live")} style={{ height }}
        onLayout={({ bounds }) => pane.measure(key, { top: bounds.origin.y, height: bounds.size.height }, p.row)}
        ref={ref => {
          anchor = { measure: async () => {
            const rect = await ref.measure()
            if (p.row.historyIndex === undefined) {
              waiting.set(true)
              await gate
              if (scenario === "reject") throw Error("View detached")
            } else if (p.row.id === "reply") {
              reads.update(n => n + 1)
              // The new key still exists, but another occurrence arrived
              // while its actual history view was being measured.
              if (scenario === "conflict") rows.set([...rows().slice(0, 3), row("reply", 3)])
            }
            return rect
          } } as unknown as ViewRef
          pane.register(key, anchor)
        }}>
        <Text>{p.row.id}</Text>
      </View>
    )
  }
  return (
    <>
      <View testID="latest" class="h-10" onPress={pane.latest}>
        <Text>{pane.paging() ? "Seeking" : pane.following() ? "Latest" : "Reading"}</Text>
      </View>
      <Scroll testID="history" class="flex-1" ref={pane.bind} onScroll={pane.onScroll} onLayout={({ bounds }) => pane.viewportLayout(bounds.size.height)}>
        <View onLayout={({ bounds }) => pane.contentLayout(bounds.size.height)}>
          <Each of={rows()} key={rowKey}>{r => <Item row={r()} />}</Each>
        </View>
      </Scroll>
    </>
  )
}

function Fixture() {
  return (
    <View class="flex-1">
      <View class="h-10 flex-row">
        <View testID="toggle" class="w-24" onPress={() => shown.set(!shown())}><Text>Panel</Text></View>
        <View testID="publish" class="w-24" onPress={publish}><Text>Publish</Text></View>
        <View testID="release" class="w-24" onPress={release}><Text>Release</Text></View>
        <Text>{waiting() ? "Measuring" : "Ready"}</Text>
        <Text>{"Reads " + reads()}</Text>
        <Text>{notice() || "OK"}</Text>
      </View>
      <If when={shown()}><Pane /></If>
    </View>
  )
}
mount(Fixture)
