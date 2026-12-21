import { createMemo, createSignal, For, Show } from "solid-js"
import { compareCells, type Cell } from "../../comparison"
import type { NumericBinding } from "./DataView"
import type { Grid } from "./model"
import { ReviewAnswer, type Interaction } from "./ReviewAnswer"

function exportRows(columns: string[], rows: Cell[][]) {
  const blob = new Blob([JSON.stringify({ columns, rows }, null, 2)], { type: "application/json" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  try {
    link.href = url
    link.download = "lotus-table.json"
    document.body.appendChild(link)
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }
}

export function AnswerTable(props: Interaction & { data: Grid; binding?: NumericBinding }) {
  const { type, columns, rows, filter, title } = props.data
  const choose = type === "comparison" || !!props.binding
  const options = [...new Set(rows.map(row => row[filter]))]
  const [search, setSearch] = createSignal("")
  const [selected, setSelected] = createSignal(-1)
  const [sort, setSort] = createSignal({ index: -1, descending: false })
  const [local, setLocal] = createSignal<Cell[]>()
  const choice = () => props.binding ? rows[props.binding.read()] : local()
  const setChoice = (row?: Cell[]) => {
    if (props.binding) props.binding.write(row ? rows.indexOf(row) : -1)
    else setLocal(row)
  }
  const [error, setError] = createSignal(false)
  const visible = createMemo(() => {
    const needle = search().trim().toLocaleLowerCase()
    const result = rows.filter(row => (selected() < 0 || row[filter] === options[selected()]) &&
      (!needle || row.some(cell => String(cell).toLocaleLowerCase().includes(needle))))
    const { index, descending } = sort()
    if (index >= 0) result.sort((a, b) => compareCells(a[index], b[index]) * (descending ? -1 : 1))
    return result
  })
  const download = () => {
    setError(false)
    try { exportRows(columns, visible()) }
    catch { setError(true) }
  }
  return <>
    <div class="flex flex-wrap items-center gap-2">
      <input type="search" class="grow" maxlength={256} aria-label={props.text("answer_data_search")} placeholder={props.text("answer_data_search")}
        onInput={e => { setChoice(undefined); setSearch(e.currentTarget.value) }} />
      <Show when={filter >= 0}>
        <select aria-label={columns[filter]} onChange={e => { setChoice(undefined); setSelected(Number(e.currentTarget.value)) }}>
          <option value="-1">{props.text("comparison_all")}</option>
          <For each={options}>{(option, index) =>
            <option value={index()}>{option === "" ? props.text("comparison_blank") : option}</option>
          }</For>
        </select>
      </Show>
      <small role="status">{visible().length} / {rows.length}</small>
      <button type="button" disabled={!visible().length} onClick={download}>{props.text("answer_data_export")}</button>
      <Show when={error()}><small role="alert">{props.text("run_diagnostics_download_failed")}</small></Show>
    </div>
    <div class="max-h-80 min-w-0 overflow-auto overscroll-contain">
      <table aria-label={title}>
        <thead class="sticky top-0 bg-sidebar"><tr>
          <Show when={choose}><th scope="col">{props.text("answer_data_choose")}</th></Show>
          <For each={columns}>{(column, index) =>
            <th scope="col" aria-sort={sort().index !== index() ? "none" : sort().descending ? "descending" : "ascending"}>
              <button type="button" onClick={() => setSort(prev => ({
                index: index(), descending: prev.index === index() && !prev.descending,
              }))}>
                <bdi>{column}</bdi> <span aria-hidden="true">{sort().index !== index() ? "↕︎" : sort().descending ? "↓" : "↑"}</span>
              </button>
            </th>
          }</For>
        </tr></thead>
        <tbody><For each={visible()}>{row =>
          <tr>
            <Show when={choose}>
              <td><button type="button" aria-pressed={choice() === row ? "true" : "false"}
                onClick={() => setChoice(choice() === row ? undefined : row)}>
                {props.text("answer_data_choose")} <span class="sr-only">{row[0]}</span>
              </button></td>
            </Show>
            <For each={row} keyed={false}>{cell => <td dir="auto">{cell()}</td>}</For>
          </tr>
        }</For></tbody>
      </table>
    </div>
    <Show when={type === "comparison" && choice()} keyed>{row =>
      <ReviewAnswer text={props.text} onDraft={props.onDraft}
        value={JSON.stringify({ title, choice: Object.fromEntries(columns.map((column, i) => [column, row[i]])) }, null, 2)} />
    }</Show>
  </>
}
