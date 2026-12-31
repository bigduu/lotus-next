import { computed, signal, Text, View } from "nsh"
import { Button, Checkbox, ProgressBar, SelectField, TextField, ValueChart, typography } from "../lotus-kit"
import { compareCells, type Comparison } from "../../src/solid/markdown/comparison"
import type { Chart, Field, Form, Grid } from "../../src/solid/markdown/library/data/model"
import { initial, type Control } from "../../src/solid/markdown/library/v4/values"
import { text as tr } from "./preferences"
import { pageSize } from "./AnswerDocument"

export type Selection = { field?: string; read: () => number; write: (value: number) => void }

// Keep entered text (including incomplete numbers) and calculated values with
// the parsed document. Model IDs are only unique within a single fenced block.
export function answerEdits(current: () => boolean) {
  const values = signal(new Map<Control, number>())
  const fields = new Map<Field, string>()
  const read = (block: Control) => values().get(block) ?? initial(block)
  function write(block: Control, value: number) {
    if (current()) values.set(new Map(values()).set(block, value))
  }
  return { fields, current, read, write }
}
export type AnswerEdits = ReturnType<typeof answerEdits>

export function pages(count: () => number, id: string) {
  const requested = signal(0)
  const total = () => Math.max(1, Math.ceil(count() / pageSize))
  const page = () => Math.min(requested(), total() - 1)
  return {
    slice: <T,>(items: T[]) => items.slice(page() * pageSize, (page() + 1) * pageSize),
    reset: () => requested.set(0),
    controls: () => (
      <If when={total() > 1}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Button compact id={id + "-previous"} disabled={!page()} label={tr("subagent_previous_page")}
            onPress={() => requested.set(Math.max(0, page() - 1))} />
          <Text class={typography.muted}>{page() + 1 + " / " + total()}</Text>
          <Button compact id={id + "-next"} disabled={page() + 1 >= total()} label={tr("subagent_next_page")}
            onPress={() => requested.set(page() + 1)} />
        </View>
      </If>
    ),
  }
}

export function AnswerTable(p: { id: string; table: Grid | Comparison; binding?: Selection }) {
  const { columns, rows, filter, title } = p.table
  const bars = "bars" in p.table ? p.table.bars : -1
  const max = bars < 0 ? 0 : Math.max(...rows.map(row => Number(row[bars])))
  const query = signal(""), column = signal(-1), direction = signal(1), option = signal("")
  const comparison = "type" in p.table && p.table.type === "comparison"
  const local = signal(-1)
  const chosen = () => p.binding?.read() ?? local()
  const choose = (index: number) => p.binding ? p.binding.write(index) : local.set(index)
  const criterion = (index: number) => "bars" in p.table ? String(rows[index][filter]) : rows[index][filter]
  const filters = filter < 0 ? [] : [...new Set(rows.map((_, i) => criterion(i)))]
  const visible = computed(() => {
    const search = query().trim().toLowerCase(), field = column(), name = option()
    const list = rows.map((_, i) => i).filter(i =>
      (!name || criterion(i) === filters[Number(name)]) &&
      (!search || rows[i].some(value => String(value).toLowerCase().includes(search))))
    return field < 0 ? list : list.sort((a, b) => direction() * compareCells(rows[a][field], rows[b][field]))
  })
  const pager = pages(() => visible().length, p.id)
  function sort(i: number) {
    direction.set(i === column() ? -direction() : 1)
    column.set(i)
    pager.reset()
  }
  return (
    <View class="w-full min-w-0 gap-2">
      <Text class={typography.subtitle}>{title}</Text>
      <TextField testID={p.id + "-search"} variant="compact" verbatim value={query()} maxLength={256}
        accessibilityLabel={tr("answer_data_search")} placeholder={tr("answer_data_search")}
        onChange={event => { choose(-1); query.set(event.value); pager.reset() }} />
      <If when={filter >= 0}>
        <SelectField id={p.id + "-filter"} label={columns[filter]} value={option()}
          options={[{ value: "", label: tr("comparison_all") },
            ...filters.map((v, i) => ({ value: String(i), label: String(v) || tr("comparison_blank") }))]}
          onChange={value => { choose(-1); option.set(value); pager.reset() }} />
      </If>
      <View class="flex-row flex-wrap gap-1">
        <Each of={columns} key={(_, i) => i}>
          {(label, i) => <Button compact id={p.id + "-sort-" + i()}
            label={label() + (column() === i() ? direction() === 1 ? " ↑" : " ↓" : "")} onPress={() => sort(i())} />}
        </Each>
      </View>
      <If when={!visible().length}><Text class={typography.muted}>{tr("activity_no_matches")}</Text></If>
      <Each of={pager.slice(visible())} key={i => i}>
        {i => (
          <View class="gap-1 rounded-lg border border-border p-2">
            <Each of={columns} key={(_, index) => index}>
              {(name, index) => <Text class={typography.body}>
                {name() + "   " + (String(rows[i()][index()]) || tr("comparison_blank"))}
              </Text>}
            </Each>
            <If when={max > 0}>
              <ProgressBar id={p.id + "-bar-" + i()} label={columns[bars]} fraction={Number(rows[i()][bars]) / max} />
            </If>
            <If when={!!p.binding || comparison}>
              <Button compact id={p.id + "-choose-" + i()}
                label={tr("answer_data_choose") + (chosen() === i() ? " ✓" : "")}
                onPress={() => choose(chosen() === i() ? -1 : i())} />
            </If>
          </View>
        )}
      </Each>
      {pager.controls()}
      <If when={comparison && chosen() >= 0}>
        <Text class={typography.body} testID={p.id + "-selection"}>
          {columns.map((name, i) => name + "   " + (rows[chosen()]?.[i] ?? "")).join("\n")}
        </Text>
      </If>
    </View>
  )
}

export function AnswerChart(p: { id: string; chart: Chart; binding?: Selection }) {
  const { title, points, kind } = p.chart
  const index = signal(0)
  const selected = () => p.binding?.read() ?? index()
  return (
    <View class="w-full min-w-0 gap-2">
      <Text class={typography.subtitle}>{title}</Text>
      <ValueChart id={p.id + "-plot"} kind={kind} title={title} points={points} />
      <SelectField id={p.id + "-point"} label={tr("answer_data_choose")} value={String(selected())}
        options={points.map(([label], i) => ({ label: i + 1 + " · " + label, value: String(i) }))}
        onChange={s => {
          const i = Number(s)
          if (!Number.isInteger(i) || !points[i]) return
          if (p.binding) p.binding.write(i)
          else index.set(i)
        }} />
      <Text class={typography.subtitle}>{points[selected()].join("   ")}</Text>
    </View>
  )
}

function valid(field: Field, value: string) {
  if (!value.trim()) return !field.required
  if (field.type === "select") return field.options.includes(value)
  if (field.type !== "number") return true
  const n = Number(value)
  return /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()) && Number.isFinite(n) &&
    n >= (field.min ?? -Infinity) && n <= (field.max ?? Infinity)
}

export function AnswerForm(p: { id: string; form: Form; binding?: Selection; edits: AnswerEdits }) {
  const fields = p.form.fields
  const values = fields.map(f => signal(p.edits.fields.get(f) ??
    (f.label === p.binding?.field ? String(p.binding.read()) : "")))
  const review = signal(false)
  const ready = () => fields.every((field, i) => valid(field, values[i]()))
  function write(i: number, value: string) {
    if (!p.edits.current()) return
    p.edits.fields.set(fields[i], value)
    review.set(false)
    values[i].set(value)
    if (fields[i].label === p.binding?.field)
      p.binding.write(value.trim() && valid(fields[i], value) ? Number(value) : NaN)
  }
  return (
    <View class="gap-2">
      <Text class={typography.subtitle}>{p.form.title}</Text>
      <Text class={typography.muted}>{tr("answer_data_input_hint")}</Text>
      <Each of={fields} key={(_, i) => i}>
        {(field, index) => {
          const f = field(), i = index(), id = p.id + "-field-" + i
          const label = f.label + (f.required ? " *" : "")
          if (f.type === "toggle") return <Checkbox id={id} label={label} checked={values[i]() === "1"}
            onChange={checked => write(i, checked ? "1" : "")} />
          if (f.type === "select") return <SelectField id={id} label={label} value={values[i]()}
            options={f.options.map(value => ({ label: value, value }))} onChange={value => write(i, value)} />
          return (
            <View class="gap-1">
              <Text class={review() && !valid(f, values[i]()) ? "text-sm text-destructive" : typography.body}>
                {label + (f.type === "number" ? "   " + (f.min ?? "−∞") + " … " + (f.max ?? "∞") : "")}
              </Text>
              <TextField testID={id} accessibilityLabel={label} value={values[i]()} maxLength={512} variant="compact"
                verbatim onChange={e => write(i, e.value)} />
            </View>
          )
        }}
      </Each>
      <Button id={p.id + "-review"} compact label={tr("answer_data_review")} onPress={() => review.set(true)} />
      <If when={review()}>
        <Text class={typography.body} testID={p.id + "-summary"}>
          {ready() ? fields.map((f, i) => f.label + "   " +
            (f.type === "toggle" ? values[i]() ? "✓" : "—" : values[i]() || "—")).join("\n") : tr("answer_data_incomplete")}
        </Text>
      </If>
    </View>
  )
}
