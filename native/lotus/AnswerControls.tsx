import { computed, signal, Text, View, type JSX } from "nsh"
import { Button, Checkbox, DiffViewer, ProgressBar, RangeField, typography } from "../lotus-kit"
import type { ComposedBlock, Choice, Output } from "../../src/solid/markdown/library/v4/model"
import { evaluateBlocks, total, type Control } from "../../src/solid/markdown/library/v4/values"
import type { View as JsxView } from "../../src/solid/markdown/library/v5/model"
import type { Value } from "../../src/solid/markdown/library/v5/types"
import type { TaskBlock } from "../../src/solid/markdown/answerLayout"
import { AnswerChart, AnswerForm, AnswerTable, type AnswerEdits, type Selection } from "./AnswerData"
import { AnswerTasks, type TaskProjection } from "./AnswerTasks"
import { text as tr } from "./preferences"

export function Flow(p: { count: number; render: (index: number) => JSX.Element; columns?: number; tone?: string; gap?: number }) {
  const indices = Array.from({ length: p.count }, (_, i) => i)
  const width = signal(0)
  const columns = () => Math.max(1, Math.min(p.columns ?? 1, Math.floor(width() / 206)))
  const box = p.tone === "accent" ? "rounded-lg border border-primary bg-accent p-2"
    : p.tone === "warm" ? "rounded-lg border border-border bg-orange-500/10 p-2"
      : p.tone ? "rounded-lg border border-border p-2" : ""
  const gap = Math.min(16, (p.gap ?? 2) * 4)
  return (
    <View class={"w-full min-w-0 " + box}>
      <View class="w-full min-w-0 flex-row flex-wrap" style={{ gap }}
        onLayout={({ bounds }) => width.set(bounds.size.width)}>
        <Each of={indices} key={i => i}>
          {i => <View class="min-w-0 gap-1" style={{ width: columns() === 1 ? "100%" :
            Math.floor((width() - (columns() - 1) * gap) / columns()) }}>{p.render(i())}</View>}
        </Each>
      </View>
    </View>
  )
}

function Options(p: { id: string; block: Choice; read: () => number; write: (i: number) => void }) {
  const { block } = p
  const peak = Math.max(...block.points.map((_, i) => total(block, i))) || 1
  return (
    <View class="gap-1">
      <Text class={typography.subtitle}>{block.label}</Text>
      <Each of={block.points} key={(_, i) => i}>
        {(item, i) => (
          <View class="gap-1">
            <Button compact id={p.id + "-choice-" + i()} label={item()[0] + "   " + total(block, i())}
              variant={p.read() === i() ? "primary" : "outline"} onPress={() => p.write(i())} />
            <If when={!!block.series}>
              <Text class={typography.muted}>{block.series?.[0] + " " + item()[1] + " · " +
                block.series?.[1] + " " + block.second?.[i()]}</Text>
            </If>
            <If when={block.type === "bars"}>
              <ProgressBar id={p.id + "-bar-" + i()} label={item()[0]} fraction={total(block, i()) / peak} />
            </If>
          </View>
        )}
      </Each>
    </View>
  )
}

function result(node: Output, value: number | null) {
  if (value === null) return tr("ui_value_unavailable")
  return (node.prefix ?? "") + value.toLocaleString(undefined, {
    minimumFractionDigits: node.digits ?? 0, maximumFractionDigits: node.digits ?? 6,
  }) + (node.unit ? " " + node.unit : "")
}

const symbols = { coffee: "☕", clock: "◷", package: "▣", info: "ⓘ", chart: "▥", trend: "↗", calendar: "▦" }

export function layoutControls(composed: ComposedBlock[], tasks: TaskProjection, edits: AnswerEdits) {
  const { read } = edits
  const outputs = computed(() => evaluateBlocks(composed, read))
  function binding(block: Control): Selection {
    return { field: "field" in block ? block.field : undefined, read: () => read(block),
      write: value => edits.write(block, value) }
  }
  function render(node: ComposedBlock | TaskBlock, id: string): JSX.Element {
    if ("children" in node) {
      return <Flow count={node.children.length} render={i => render(node.children[i], id + "-" + i)}
        tone={node.type === "box" ? node.tone : undefined}
        columns={node.type === "row" ? node.children.length : node.type === "grid" ? node.columns : 1} />
    }
    if (node.type === "divider") return <View class="h-px bg-border" />
    if (node.type === "icon") return <Text class={typography.subtitle}>{symbols[node.name]}</Text>
    if ("text" in node) return <Text class={node.type === "text" ? typography.body :
      node.type === "badge" ? "self-start rounded-lg bg-accent px-2 py-1 text-xs text-foreground" : typography.subtitle}>{node.text}</Text>
    if (node.type === "slider") return <RangeField id={id + "-slider"} label={node.label} min={node.min} max={node.max}
      step={node.step} value={read(node)} unit={node.unit} onChange={binding(node).write} />
    if (node.type === "value") return (
      <View class="min-w-0">
        <Text class={typography.muted}>{node.label}</Text>
        <Text class="text-lg font-semibold text-foreground" testID={id + "-result"}>{result(node, outputs().get(node) ?? null)}</Text>
      </View>
    )
    if (node.type === "segmented" || node.type === "bars")
      return <Options id={id} block={node} read={() => read(node)} write={binding(node).write} />
    if (node.type === "diff" && node.source === "answer.patch") return (
      <View class="gap-1">
        <Text class={typography.muted}>{tr("library_patch") + " · " + tr("library_model")}</Text>
        <DiffViewer id={id} lines={node.patch.split("\n")} />
      </View>
    )
    if (node.type === "chart") return <AnswerChart id={id} chart={node} binding={"id" in node ? binding(node) : undefined} />
    if (node.type === "table" || node.type === "comparison")
      return <AnswerTable id={id} table={node} binding={"id" in node ? binding(node) : undefined} />
    if (node.type === "form") return <AnswerForm id={id} form={node} edits={edits} binding={"id" in node ? binding(node) : undefined} />
    if (node.type === "tasks" || node.type === "metric" || node.type === "progress" || node.type === "breakdown" ||
        node.type === "kanban" || node.type === "dag") return <AnswerTasks id={id} node={node} tasks={tasks} />
    return null
  }
  return render
}

export function JsxControl(p: { id: string; node: JsxView; update: (id: string, value?: Value) => void }): JSX.Element {
  const view = p.node
  const label = view.label ?? view.children[0]?.content ?? ""
  const change = (value?: Value) => { if (view.id) p.update(view.id, value) }
  if (view.type === "Button") return <Button compact id={p.id + "-button"} label={label}
    disabled={!!view.disabled} onPress={() => { if (!view.disabled) change() }} />
  if (view.type === "Slider") return <RangeField id={p.id + "-slider"} label={label} min={view.min!} max={view.max!}
    step={view.step!} value={Number(p.node.value)} unit={view.unit} onChange={change} />
  if (view.type === "Checkbox") return <Checkbox id={p.id + "-check"} label={label}
    checked={p.node.value === true} onChange={change} />
  if (view.type === "Tabs") return (
    <View class="gap-1">
      <Text class={typography.muted}>{label}</Text>
      <View class="flex-row flex-wrap gap-1">
        <Each of={view.options!} key={(_, i) => i}>
          {(value, i) => <Button compact id={p.id + "-option-" + i()} label={String(value())}
            variant={p.node.value === value() ? "primary" : "outline"} onPress={() => change(value())} />}
        </Each>
      </View>
    </View>
  )
  if (view.type === "Metric") return (
    <View class="min-w-0">
      <Text class={typography.muted}>{label}</Text>
      <Text class="text-lg font-semibold text-foreground" testID={p.id + "-metric"}>
        {String(p.node.value) + (view.unit ? " " + view.unit : "")}
      </Text>
    </View>
  )
  if (view.data?.type === "chart") return <AnswerChart id={p.id} chart={view.data} />
  if (view.data?.type === "table") return <AnswerTable id={p.id} table={view.data} />
  if (view.type === "Heading" || view.type === "Text" || view.type === "Badge")
    return <Text class={view.type === "Text" ? typography.body : typography.subtitle}>{label}</Text>
  return <Flow count={view.children.length} tone={view.type === "Box" ? view.tone ?? "neutral" : view.tone}
    gap={view.gap} columns={view.type === "Row" ? view.children.length : view.type === "Grid" ? view.cols : 1}
    render={i => <JsxControl id={p.id + "-" + i} node={p.node.children[i]} update={p.update} />} />
}
