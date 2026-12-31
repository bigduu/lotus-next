import { host, mount, Scroll, signal, Text, View, type ViewRef } from "nsh"
import type { Conversation } from "./conversation"
import { createTranscriptScroll, rowKey } from "./transcriptScroll"

function page(start: number, count: number) {
  return Array.from({ length: count }, (_, i) => ({
    role: "user" as const, id: "m" + (i + start), historyIndex: i + start, content: "", created_at: "",
  }))
}

// AppKit can leave gaps in both the registered views and layout callbacks.
// The visible first row need not be one of the missing rows.
function Fixture() {
  const rows = signal(page(800, 200))
  const notice = signal("")
  const searchJump = signal<{ session: string; message: string } | null>(null)
  const missing = host.params.missing
  let release: (() => void) | undefined
  function gap(index: number) {
    return index === 900 || index % 8 === 2 || (missing === "head" && index < 806)
  }
  function register(row: ReturnType<typeof page>[number], ref: ViewRef) {
    const id = rowKey(row)
    if (missing === "before" || missing === "after") {
      pane.register(id, { measure: async () => { throw Error("View detached") } } as unknown as ViewRef)
    } else if (missing === "replaced") {
      const previous = {} as ViewRef
      pane.register(id, previous)
      pane.register(id, ref)
      pane.forget(id, previous)
    } else if (!gap(row.historyIndex)) pane.register(id, ref)
  }
  const pane = createTranscriptScroll({
    base: () => "fixture", selected: () => "history", info: () => ({ birth: "original" }),
    rows, loading: () => false, notice, searchJump,
    lines: () => ({ window: { before: rows()[0].id, start: rows()[0].historyIndex } }),
    async loadOlder() {
      if (host.params.defer) await new Promise<void>(resolve => { release = resolve })
      rows.update(tail => [...page(700, 100), ...tail])
    },
  } as unknown as Conversation)
  return (
    <View class="flex-1">
      <View testID="release" class="h-10" onPress={() => {
        if (missing === "replaced") searchJump.set({ session: "history", message: "m900" })
        else release?.()
      }}><Text>{notice() || "Resolve page"}</Text></View>
      <Scroll ref={pane.bind} testID="transcript" class="flex-1" onLayout={({ bounds }) => pane.viewportLayout(bounds.size.height)} onScroll={pane.onScroll}
        onScrollDragStart={pane.beginGesture} onScrollDragEnd={pane.endGesture} onWheel={pane.noteInput}>
        <View onLayout={({ bounds }) => pane.contentLayout(bounds.size.height)}>
          <View testID="earlier" class="h-10" onPress={() => void pane.older()}><Text>Earlier</Text></View>
          <Each of={rows()} key={rowKey}>
            {row => (
              <View testID={row().id} ref={ref => register(row(), ref)} class="h-10"
                onLayout={({ bounds }) => {
                  const index = row().historyIndex
                  if (missing === "all" || missing === "before" || gap(index)) return
                  const measure = () => pane.measure(rowKey(row()), { top: bounds.origin.y, height: bounds.size.height }, row())
                  if (missing === "after" && index === 800 && bounds.origin.y > 40) setTimeout(measure, 50)
                  else measure()
                }}>
                <Text>{row().id}</Text>
              </View>
            )}
          </Each>
        </View>
      </Scroll>
    </View>
  )
}
mount(Fixture)
