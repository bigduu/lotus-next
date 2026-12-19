import { labels as kitLabels } from "./labels"
import { computed, OffscreenCanvas, signal, Scroll, View, Text, windowSize } from "nsh"
import { Segments } from "./Segments"
import { Button } from "./Button"
import { focusRing } from "./tokens"

type Cell = { value: string; line?: number; change?: "add" | "remove" }
type Row = { left?: Cell; right?: Cell; meta?: string }

// Pair only adjacent deletion and insertion blocks. A hunk restarts both
// cursors, and an absent side never consumes a line number.
export function diffRows(lines: readonly string[], mode = "split") {
  const rows: Row[] = []
  let before: number | undefined, after: number | undefined
  let removed: Cell[] = [],
    added: Cell[] = []
  let oldRemaining = 0,
    newRemaining = 0
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push({ left: removed[i], right: added[i] })
    }
    removed = []
    added = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "")
    if (!line && i === lines.length - 1) break
    if (line.startsWith("@@") || line.startsWith("diff --git ")) {
      flush()
      const offsets = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      before = offsets && Number.isSafeInteger(+offsets[1]) ? +offsets[1] : undefined
      after = offsets && Number.isSafeInteger(+offsets[3]) ? +offsets[3] : undefined
      oldRemaining = offsets ? Number(offsets[2] ?? 1) : 0
      newRemaining = offsets ? Number(offsets[4] ?? 1) : 0
      rows.push({ meta: line })
      continue
    }
    if (oldRemaining <= 0 && newRemaining <= 0 && /^(--- |\+\+\+ )/.test(line)) continue
    if (line.startsWith("\\") || !/^[ +-]/.test(line)) {
      flush()
      rows.push({ meta: line })
      continue
    }
    const value = mode === "diff" ? line : line.slice(1)
    const left: Cell = { line: before, value }
    const right: Cell = { line: after, value }
    if (!line.startsWith("+")) {
      oldRemaining--
      if (before !== undefined) before++
    }
    if (!line.startsWith("-")) {
      newRemaining--
      if (after !== undefined) after++
    }
    if (line.startsWith("-")) left.change = "remove"
    if (line.startsWith("+")) right.change = "add"
    if (mode !== "split") {
      if ((mode === "before" && right.change) || (mode === "after" && left.change)) continue
      rows.push({ left: right.change || mode === "after" ? right : left })
    } else if (left.change) {
      if (added.length) flush()
      removed.push(left)
    } else if (right.change) {
      added.push(right)
    } else {
      flush()
      rows.push({ left, right })
    }
  }
  flush()
  return rows
}

export interface DiffViewerProps {
  id: string
  lines: readonly string[]
  labels?: [string, string, string, string, string]
  wrapLabel?: string
}

const code = "min-h-5 flex-1 px-2 font-mono text-xs leading-5 "
function rowStyle(change?: Cell["change"]) {
  if (change === "remove") return code + "bg-red-500/10 text-red-700 dark:text-red-400"
  if (change === "add") return code + "bg-green-500/10 text-green-700 dark:text-green-400"
  return code + "text-foreground"
}

function DiffCell(p: { cell?: Cell; gutter: number }) {
  return (
    <View class="min-h-5 min-w-0 flex-1 flex-row">
      <If when={p.gutter > 0}>
        <Text
          class="border-r border-border px-1 text-right font-mono text-xs leading-5 text-muted-foreground"
          style={{ width: p.gutter }}
        >
          {p.cell?.line ?? ""}
        </Text>
      </If>
      <Text class={rowStyle(p.cell?.change)}>{p.cell?.value || " "}</Text>
    </View>
  )
}

export function DiffViewer(p: DiffViewerProps) {
  const mode = signal("diff"),
    limit = signal(200),
    width = signal(340),
    wrap = signal(false)
  const labels = () => {
    const t = kitLabels()
    return p.labels ?? [t.unified, t.split, t.before, t.after, t.more]
  }
  const rows = computed(() => diffRows(p.lines, mode()))
  const visible = computed(() => rows().slice(0, limit()))
  const split = () => mode() === "split"
  const gutter = computed(() =>
    mode() === "diff"
      ? 0
      : visible().reduce(
          (n, row) => Math.max(n, String(Math.max(row.left?.line ?? 0, row.right?.line ?? 0)).length * 8 + 12),
          32,
        ),
  )
  const contentWidth = computed(() => {
    if (wrap()) return width()
    const context = new OffscreenCanvas(1, 1).getContext("2d")
    context.font = "12px monospace"
    const measure = (value?: string) =>
      value ? Math.ceil(context.measureText(value.replace(/\t/g, "        ")).width) : 0
    let maximum = width()
    for (const row of visible()) {
      const cell = Math.max(measure(row.left?.value), measure(row.right?.value)) + 20 + gutter()
      maximum = Math.max(maximum, measure(row.meta) + 20, cell * (split() ? 2 : 1))
    }
    return maximum
  })
  return (
    <View class="gap-1" onLayout={(e) => width.set(Math.max(1, e.bounds.size.width - 2))}>
      <View class="flex-row items-center justify-between gap-2">
        <Scroll horizontal class="h-10 min-w-0 flex-1">
          <Segments
            id={p.id}
            value={mode()}
            compact
            options={["diff", "split", "before", "after"].map((value, i) => ({ value, label: labels()[i] }))}
            change={(v) => {
              limit.set(200)
              mode.set(v)
            }}
          />
        </Scroll>
        <View
          testID={p.id + "-wrap"}
          role="button"
          accessible
          focusable
          accessibilityLabel={p.wrapLabel ?? kitLabels().wrap}
          accessibilityState={{ selected: wrap() }}
          focusVisibleStyle={focusRing()}
          onPress={() => wrap.update((v) => !v)}
          class={wrap() ? "rounded-lg bg-accent px-2 py-1" : "rounded-lg px-2 py-1 hover:bg-accent"}
        >
          <Text class="text-xs font-medium text-foreground">{p.wrapLabel ?? kitLabels().wrap}</Text>
        </View>
      </View>
      <Scroll
        class="rounded-xl border border-border bg-background"
        style={{ maxHeight: Math.min(512, windowSize().height / 2) }}
      >
        <Scroll horizontal>
          <View testID={p.id + "-body"} selectable style={{ width: contentWidth() }}>
            <Each of={visible()}>
              {(row) => (
                <If
                  when={row().meta !== undefined}
                  else={
                    <View class="min-h-5 flex-row">
                      <DiffCell cell={row().left} gutter={gutter()} />
                      <If when={split()}>
                        <View class="w-px bg-border" />
                        <DiffCell cell={row().right} gutter={gutter()} />
                      </If>
                    </View>
                  }
                >
                  <Text class="min-h-5 bg-muted px-2 font-mono text-xs leading-5 text-muted-foreground">
                    {row().meta || " "}
                  </Text>
                </If>
              )}
            </Each>
          </View>
        </Scroll>
        <If when={rows().length > limit()}>
          <Button compact id={p.id + "-more"} label={labels()[4]} onPress={() => limit.update((n) => n + 200)} />
        </If>
      </Scroll>
    </View>
  )
}
