import { createMemo, For, Show } from "solid-js"
import {
  parseUnifiedDiffLines, parseUnifiedDiffSideBySideRows, type DiffLineKind,
} from "@shared/utils/resultFormatters"
import { cn } from "@/lib/utils"
import { createUiText } from "../shell/uiText"

const lineStyle: Partial<Record<DiffLineKind, string>> = {
  add: "bg-green-500/10 text-green-700 dark:text-green-400",
  modified_add: "bg-green-500/10 text-green-700 dark:text-green-400",
  remove: "bg-red-500/10 text-red-700 dark:text-red-400",
  modified_remove: "bg-red-500/10 text-red-700 dark:text-red-400",
  hunk: "bg-muted/70 text-muted-foreground",
  meta: "text-muted-foreground",
  gap: "text-muted-foreground/50",
}

export function DiffBody(props: { value: string; path: string; wrap: boolean; split: boolean; headers?: boolean }) {
  const text = createUiText()
  const duplicate = (line: string) => !props.headers && (line.startsWith("--- ") || line.startsWith("+++ "))
  const lines = createMemo(() => props.split ? [] : parseUnifiedDiffLines(props.value).filter((line) => !duplicate(line.text)))
  const rows = createMemo(() => props.split ? parseUnifiedDiffSideBySideRows(props.value)
    .filter((line) => line.kind !== "meta" || !duplicate(line.text ?? "")) : [])
  const whitespace = () => props.wrap ? "whitespace-pre-wrap break-words" : "whitespace-pre"
  return (
    <Show when={props.value.trim()}>
      <div class="overflow-x-auto font-mono text-xs leading-relaxed">
        <Show when={props.split} fallback={
          <div role="table" aria-label={text("unified_diff_3046b5d4", { v0: props.path })}>
            <For each={lines()} keyed={false}>{(line) => (
              <div role="row" class={cn("px-2.5", whitespace(), lineStyle[line().kind])}
                style={{ "min-width": props.wrap ? undefined : "max-content" }}>{line().text || " "}</div>
            )}</For>
          </div>
        }>
          <table class="w-full border-collapse" style={{ "min-width": "42rem" }}>
            <tbody>
              <For each={rows()} keyed={false}>{(row) => (
                <Show when={row().kind !== "meta" && row().kind !== "hunk"} fallback={
                  <tr><td colspan={4} class={cn("px-2 py-0.5", lineStyle[row().kind as DiffLineKind])}>{row().text}</td></tr>
                }>
                  <tr class="align-top">
                    <td class="w-8 select-none px-1 text-right text-muted-foreground/60">{row().oldLineNumber}</td>
                    <td class={cn("w-1/2 px-2", whitespace(), ["remove", "modified"].includes(row().kind) && lineStyle.remove)}>
                      {row().kind === "add" ? "" : row().oldText ?? row().text}
                    </td>
                    <td class="w-8 select-none px-1 text-right text-muted-foreground/60">{row().newLineNumber}</td>
                    <td class={cn("w-1/2 px-2", whitespace(), ["add", "modified"].includes(row().kind) && lineStyle.add)}>
                      {row().kind === "remove" ? "" : row().newText ?? row().text}
                    </td>
                  </tr>
                </Show>
              )}</For>
            </tbody>
          </table>
        </Show>
      </div>
    </Show>
  )
}
