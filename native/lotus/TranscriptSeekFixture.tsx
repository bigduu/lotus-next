import { cleanup, host, mount, Scroll, signal, Text, View, type ViewRef } from "nsh"
import type { Conversation } from "./conversation"
import { createTranscriptScroll, rowKey } from "./transcriptScroll"

// Both test drivers disable NSH's lazy Each rendering. Keep the same sized
// holes in a real Scroll until the viewport is near the requested row.
const scenario = host.params.scenario
const start = scenario === "missing" ? 0 : 300
const rows = Array.from({ length: 200 }, (_, i) => ({
  id: "row-" + i, historyIndex: start + i, role: "user" as const, content: "m" + i, created_at: "",
}))
const ids = rows.map(row => row.id)
if (scenario === "hidden") ids.push("row-400")
const notice = signal("")
const searchJump = signal<ReturnType<Conversation["searchJump"]>>(null)
const show = signal(true), authorized = signal(true), actor = signal("original")
const schedule = signal("schedule")
const approached = signal(0), reads = signal(0)
const externalKey = signal("")
const jump = (index: number) => searchJump.set({
  session: "history", message: "row-" + index,
  fromSide: scenario === "side" ? { current: authorized, matches: row => row.historyIndex === start + index } : undefined,
  scheduled: scenario === "moved" || scenario === "removed"
    ? { schedule: "schedule", created: "time", birth: "original", index: start + 80 } : undefined,
})
const chat = {
  base: () => "fixture", selected: () => "history",
  info: () => ({ birth: actor(), scheduleId: schedule(), created: "time" }),
  owner: authorized, sidebarView: () => ({ authorized }), sideTarget: () => "scope",
  rows: () => rows, loading: () => false, notice, searchJump,
  lines: () => ({ window: { before: start ? "earlier" : null, start, ids } }),
  async loadOlder() { reads.update(n => n + 1) },
} as unknown as Conversation

function Pane() {
  const pane = createTranscriptScroll(chat)
  const exposed = signal(false)
  const partial = signal(false)
  let near = false, timer: ReturnType<typeof setTimeout> | undefined
  cleanup(() => clearTimeout(timer))
  function arrive(y: number) {
    if (near || (partial() ? y < 3800 || y > 4550 : y < 2400 || y > 3600)) return
    if (scenario === "refine" && !partial()) {
      approached.update(n => n + 1)
      partial.set(true)
      return
    }
    near = true
    approached.update(n => n + 1)
    if (scenario === "never") return
    if (scenario === "replace") jump(10)
    timer = setTimeout(() => exposed.set(true), scenario === "manual" || scenario === "page" ? 300 : 30)
  }
  function anchor(index: number, ref: ViewRef) {
    if (index === 80 && ["revoke", "duplicate", "actor", "changed", "reject", "moved"].includes(String(scenario))) {
      const real = ref
      ref = { measure: async () => {
        const result = await real.measure()
        if (scenario === "revoke") authorized.set(false)
        if (scenario === "duplicate") ids[54] = ids[80]
        if (scenario === "changed") ids[80] = "other"
        if (scenario === "actor") actor.set("replacement")
        if (scenario === "moved") schedule.set("another")
        if (scenario === "reject") throw Error("Row detached")
        return result
      } } as unknown as ViewRef
    }
    pane.register(rowKey(rows[index]), ref)
  }
  return (
    <Scroll testID="history" ref={pane.bind} class="flex-1" onLayout={({ bounds }) => pane.viewportLayout(bounds.size.height)}
      onWheel={pane.noteInput} onScrollDragStart={pane.beginGesture} onScrollDragEnd={pane.endGesture}
      onKeyDown={({ key }) => {
        if (["Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown"].includes(key)) pane.noteInput()
      }}
      onScroll={e => {
        // A large prefix can cause a queued AppKit layout offset to arrive
        // between scrollTo and the notification of the requested position.
        if (scenario === "queued" && searchJump() && !near && e.offset.y > 2400 && e.offset.y < 3600) {
          pane.onScroll({ ...e, offset: { ...e.offset, y: 5000 } })
          pane.onScroll({ ...e, offset: { ...e.offset, y: 5250 } })
          if (!searchJump()) notice.set("Unexpected cancellation")
        }
        pane.onScroll(e)
        arrive(e.offset.y)
      }}>
      <View onLayout={({ bounds }) => pane.contentLayout(bounds.size.height)}>
        <Each of={rows} key={rowKey}>
          {(row, index) => (
            <If when={index() < 32 || (index() >= 157 && scenario !== "tail") || exposed() || (partial() && index() === 79)}
              else={<View class="h-10" />}>
              <View testID={row().id} style={{ height: index() === 79 ? (partial() ? 1100 : 130) : 40 }}
                ref={ref => anchor(index(), ref)}
                onLayout={({ bounds }) => {
                  if (scenario !== "empty") pane.measure(rowKey(row()), {
                    top: bounds.origin.y, height: bounds.size.height,
                  }, row())
                }}>
                <Text>{row().content}</Text>
              </View>
            </If>
          )}
        </Each>
      </View>
    </Scroll>
  )
}

function Fixture() {
  let trigger: ViewRef | undefined
  return (
    <View class="flex-1">
      <View class="h-10 flex-row">
        <View testID="jump" class="w-32" focusable ref={r => { trigger = r }}
          onKeyDown={({ key }) => { if (searchJump()) externalKey.set(key) }}
          onPress={() => {
            if (scenario === "page") trigger?.focus()
            jump(["missing", "hidden", "removed"].includes(String(scenario)) ? 400 : 80)
          }}><Text>Jump</Text></View>
        <View testID="switch" class="w-32" onPress={() => show.set(!show())}><Text>Switch</Text></View>
        <Text>{notice() || "OK"}</Text>
        <Text>{"pages " + reads()}</Text>
        <Text>{"approaches " + approached()}</Text>
        <Text>{searchJump() ? "seeking" : "idle"}</Text>
        <Text>{externalKey()}</Text>
      </View>
      <If when={show()}><Pane /></If>
    </View>
  )
}
mount(Fixture)
