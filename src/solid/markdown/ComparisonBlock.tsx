import { ArrowDown, ArrowUp, ArrowUpDown, ChartBar, Table2 } from "@lucide/solid"
import { createMemo, createSignal, For, Show, untrack, useContext } from "solid-js"
import { ComparisonHandoff } from "./comparisonState"
import type { MarkdownText } from "./text"
import { compareCells, type Comparison } from "./comparison"

export function ComparisonBlock(props: {
  data: Comparison; source: string; text: MarkdownText
  line?: number; messageId?: string; streaming?: boolean
}) {
  // The parent keys this instance by its immutable, closed fence.
  const data = props.data
  const options = [...new Set(data.rows.map(row => String(row[data.filter])))]
  const maximum = data.bars < 0 ? 0 : Math.max(...data.rows.map(row => Number(row[data.bars])))
  const handoff = useContext(ComparisonHandoff)
  const transfer = untrack(() => props.messageId && props.line
    ? handoff?.(props.messageId, !!props.streaming, props.line, props.source) : undefined)
  const initial = transfer?.initial ?? {
    chart: data.bars >= 0, selected: -1, sort: { index: -1, descending: false },
  }
  const [view, setView] = createSignal(initial)
  const chart = () => view().chart
  const selected = () => view().selected
  const sort = () => view().sort
  const change = (patch: Partial<ReturnType<typeof view>>) => {
    const next = setView(previous => ({ ...previous, ...patch }))
    transfer?.save?.(next)
  }
  const visible = createMemo(() => {
    const result = data.rows.filter(row => selected() < 0 || String(row[data.filter]) === options[selected()])
    const { index, descending } = sort()
    if (index >= 0) result.sort((a, b) => compareCells(a[index], b[index]) * (descending ? -1 : 1))
    return result
  })
  const changeSort = (index: number) => change({
    sort: { index, descending: sort().index === index && !sort().descending },
  })

  return <section data-lotus-comparison="" aria-label={data.title}
    class="not-prose my-3 min-w-0 overflow-hidden rounded-xl border bg-background text-sm leading-5 text-foreground">
    <div class="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
      <span class="min-w-0 font-semibold">{data.title}</span>
      <Show when={data.bars >= 0}>
        <div class="flex gap-1 rounded-lg bg-muted p-1">
          <For each={[true, false]}>{(bars) =>
            <button type="button" aria-pressed={chart() === bars ? "true" : "false"} onClick={() => change({ chart: bars })}
              class="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm">
              <Show when={bars} fallback={<Table2 class="size-4" aria-hidden="true" />}>
                <ChartBar class="size-4" aria-hidden="true" />
              </Show>
              {props.text(bars ? "comparison_chart" : "comparison_table")}
            </button>
          }</For>
        </div>
      </Show>
    </div>
    <div class="flex flex-wrap items-center gap-2 px-4 py-3 text-xs text-muted-foreground">
      <Show when={data.filter >= 0}>
        <label class="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {data.columns[data.filter]}
          <select class="min-w-0 max-w-full rounded-md border bg-background px-2 py-1.5 text-foreground"
            onChange={event => change({ selected: Number(event.currentTarget.value) })}>
            <option value="-1">{props.text("comparison_all")}</option>
            <For each={options}>{(option, index) =>
              <option value={index()} defaultSelected={initial.selected === index()}>{option || props.text("comparison_blank")}</option>
            }</For>
          </select>
        </label>
      </Show>
      <span class="ms-auto tabular-nums" role="status">{visible().length} / {data.rows.length}</span>
    </div>
    <div class="max-h-96 overflow-auto overscroll-contain border-y">
      <Show when={chart()} fallback={
        <table class="w-max min-w-full text-start text-sm" aria-label={data.title}>
          <thead class="sticky top-0 bg-sidebar text-xs"><tr>
            <For each={data.columns}>{(column, index) =>
              <th scope="col" class="min-w-28 max-w-72 text-start font-medium"
                aria-sort={sort().index !== index() ? "none" : sort().descending ? "descending" : "ascending"}>
                <button type="button" class="flex w-full items-center gap-1 px-4 py-3 text-start hover:bg-muted"
                  onClick={() => changeSort(index())}>
                  {column}
                  <Show when={sort().index === index()} fallback={<ArrowUpDown aria-hidden="true" class="size-3 shrink-0 opacity-60" />}>
                    <Show when={sort().descending} fallback={<ArrowUp aria-hidden="true" class="size-3 shrink-0" />}>
                      <ArrowDown aria-hidden="true" class="size-3 shrink-0" />
                    </Show>
                  </Show>
                </button>
              </th>
            }</For>
          </tr></thead>
          <tbody class="divide-y">
            <For each={visible()}>{(row) =>
              <tr class="hover:bg-muted/50">
                <For each={row} keyed={false}>{(cell) => <td class="max-w-72 px-4 py-2.5 align-top tabular-nums">{cell()}</td>}</For>
              </tr>
            }</For>
          </tbody>
        </table>
      }>
        <div class="grid gap-3 p-4">
          <span class="text-xs font-medium text-muted-foreground">{data.columns[data.bars]}</span>
          <For each={visible()}>{(row) =>
            <div class="grid gap-1.5">
              <div class="flex justify-between gap-3">
                <span>{row[0]}</span>
                <span class="font-medium tabular-nums">{row[data.bars]}</span>
              </div>
              <div class="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                <div class="h-full rounded-full bg-teal-600 dark:bg-teal-400"
                  style={{ width: (maximum ? Number(row[data.bars]) / maximum * 100 : 0) + "%" }} />
              </div>
            </div>
          }</For>
        </div>
      </Show>
    </div>
    <details class="px-4 py-2 text-xs text-muted-foreground">
      <summary class="cursor-pointer">{props.text("comparison_source")}</summary>
      <pre class="mt-2 max-h-64 overflow-auto whitespace-pre-wrap font-mono">{props.source}</pre>
    </details>
  </section>
}
