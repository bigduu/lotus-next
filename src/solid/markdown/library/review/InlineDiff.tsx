import { createSignal, For, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import type { MarkdownText } from "../../text"

type Part = { kind: "same" | "removed" | "added"; value: string }

// Align words and punctuation within a single short line. Cap both dimensions
// before allocating the longest-common-subsequence table.
function words(before: string, after: string) {
  const tokens = (line: string) => line.match(/[\p{L}\p{M}\p{N}_$]+|\s+|./gu) ?? []
  const a = tokens(before)
  const b = tokens(after)
  if (a.length > 128 || b.length > 128) return null
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint8Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] = a[i] === b[j] ? lengths[i + 1][j + 1] + 1 : Math.max(lengths[i + 1][j], lengths[i][j + 1])
    }
  }
  const parts: Part[] = []
  const append = (kind: Part["kind"], value: string) => {
    const last = parts.at(-1)
    if (last?.kind === kind) last.value += value
    else parts.push({ kind, value })
  }
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (a[i] === b[j]) {
      append("same", a[i++])
      j++
    } else if (j === b.length || (i < a.length && lengths[i + 1][j] >= lengths[i][j + 1])) {
      append("removed", a[i++])
    } else {
      append("added", b[j++])
    }
  }
  return parts
}

/** Only accept one complete, balanced hunk with one adjacent replacement.
 * Any other metadata, partial evidence or whitespace-only edit uses DiffBody. */
export function readInlineDiff(patch: string) {
  if (patch.length > 4096 || /[\u2028\u2029]/u.test(patch)) return null
  const lines = patch.replace(/\r?\n$/, "").split(/\r?\n/)
  const range = /^@@ -([1-9]\d{0,8})(?:,([1-9]\d?))? \+([1-9]\d{0,8})(?:,([1-9]\d?))? @@$/.exec(lines.shift() ?? "")
  if (!range || range[1] !== range[3] || lines.length > 12 ||
      Number(range[2] ?? 1) !== lines.length - 1 || Number(range[4] ?? 1) !== lines.length - 1) return null
  const index = lines.findIndex(line => line.startsWith("-"))
  if (index < 0 || !lines[index + 1]?.startsWith("+") ||
      lines[index].startsWith("--- ") || lines[index + 1].startsWith("+++ ") ||
      lines.some((line, i) => line.length > 300 || line.includes("\r") ||
        (i !== index && i !== index + 1 && line[0] !== " "))) return null
  const before = lines[index].slice(1)
  const after = lines[index + 1].slice(1)
  if (!before.trim() || !after.trim() || before.replace(/\s/g, "") === after.replace(/\s/g, "")) return null
  const parts = words(before, after)
  if (!parts) return null
  lines.splice(index, 1)
  return { first: Number(range[1]), lines: lines.map(line => line.slice(1)), index, before, after, parts }
}

const modes = ["ui_review_changes", "review_before", "review_after"] as const

export function InlineDiff(props: {
  data: NonNullable<ReturnType<typeof readInlineDiff>>
  path: string
  text: MarkdownText
  children: JSX.Element
}) {
  const [mode, select] = createSignal<typeof modes[number]>(modes[0])
  return <div class="lv-inline">
    <header>
      <bdi>{props.path}</bdi>
      <div role="group" aria-label={props.text("review_code")}>
        <For each={modes}>{item =>
          <button type="button" aria-pressed={mode() === item ? "true" : "false"}
            onClick={() => select(item)}>{props.text(item)}</button>}
        </For>
      </div>
    </header>
    <div class="lv-lines" dir="ltr" aria-live="polite">
      <For each={props.data.lines} keyed={false}>{(line, index) =>
        <div data-change={index === props.data.index ? "" : undefined}>
          <span aria-hidden="true">{props.data.first + index}</span>
          <code><Show when={index === props.data.index} fallback={line()}>
            <Show when={mode() === modes[0]} fallback={mode() === "review_before" ? props.data.before : props.data.after}>
              <For each={props.data.parts}>{part =>
                part.kind === "removed" ? <del class="bg-red-500/15 text-red-700 dark:text-red-300"
                  title={props.text("summary_diff_removed")}>{part.value}</del>
                  : part.kind === "added" ? <ins class="bg-green-500/20 text-green-800 dark:text-green-300"
                    title={props.text("summary_diff_added")}>{part.value}</ins> : part.value}
              </For>
            </Show>
          </Show></code>
        </div>}
      </For>
    </div>
    <details><summary>{props.text("ui_review_full")}</summary>{props.children}</details>
  </div>
}
