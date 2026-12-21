import { createSignal, For, Show, untrack } from "solid-js"
import type { NumericBinding } from "./DataView"
import type { Field, Form } from "./model"
import { ReviewAnswer, type Interaction } from "./ReviewAnswer"

type Value = string | boolean

function valid(field: Field, value: Value) {
  if (field.type === "toggle") return !field.required || value === true
  if (typeof value !== "string") return false
  if (!value.trim()) return !field.required
  if (field.type === "select") return field.options.includes(value)
  if (field.type === "number") {
    const n = Number(value)
    return Number.isFinite(n) && (field.min === undefined || n >= field.min) && (field.max === undefined || n <= field.max)
  }
  return value.length <= 512
}

export function AnswerForm(props: Interaction & { data: Form; binding?: NumericBinding }) {
  const { fields, title } = props.data
  const linked = fields.findIndex(field => field.label === props.binding?.field)
  const saved = untrack(() => props.binding?.read())
  const initial = Number.isFinite(saved) ? String(saved) : ""
  const [values, setValues] = createSignal<Value[]>(fields.map((f, i) =>
    i === linked ? initial : f.type === "toggle" ? false : ""))
  const [submitted, setSubmitted] = createSignal(false)
  const [review, setReview] = createSignal("")
  const invalid = (i: number) => submitted() && !valid(fields[i], values()[i])
  const change = (index: number, value: Value) => {
    if (index === linked) props.binding?.write(value === "" ? NaN : Number(value))
    setReview("")
    setValues(current => current.with(index, value))
  }
  const preview = () => {
    setSubmitted(true)
    if (fields.some((_, i) => !valid(fields[i], values()[i]))) return
    const answers = fields.map((field, i) => {
      const raw = values()[i]
      return [field.label, field.type === "number" && raw !== "" ? Number(raw) : raw]
    })
    setReview(JSON.stringify({ title, answers: Object.fromEntries(answers) }, null, 2))
  }
  return <>
    <small>{props.text("answer_data_input_hint")}</small>
    <div class="answer-fields">
      <For each={fields}>{(field, index) => {
        const i = index()
        return <label>
          <span><bdi>{field.label}</bdi>{field.required ? " *" : ""}</span>
          {field.type === "select" ?
            <select aria-invalid={invalid(i) ? "true" : "false"} required={field.required} onChange={e => change(i, e.currentTarget.value)}>
              <option value="">{props.text("answer_data_choose")}</option>
              <For each={field.options}>{option => <option value={option}>{option}</option>}</For>
            </select>
          : field.type === "toggle" ?
            <input type="checkbox" role="switch" aria-invalid={invalid(i) ? "true" : "false"} required={field.required}
              onChange={e => change(i, e.currentTarget.checked)} />
          : field.type === "number" ?
            <>
              <input type="number" step="any" value={i === linked ? initial : undefined} required={field.required} min={field.min} max={field.max}
                autocomplete="off" aria-invalid={invalid(i) ? "true" : "false"}
                onInput={e => change(i, e.currentTarget.validity.badInput ? "NaN" : e.currentTarget.value)} />
              <Show when={field.min !== undefined || field.max !== undefined}>
                <small>{field.min ?? "−∞"} … {field.max ?? "+∞"}</small>
              </Show>
            </>
          : <input type="text" autocomplete="off" maxlength={512} required={field.required} aria-invalid={invalid(i) ? "true" : "false"}
              onInput={e => change(i, e.currentTarget.value)} />}
        </label>
      }}</For>
    </div>
    <button type="button" class="justify-self-start" onClick={preview}>{props.text("answer_data_review")}</button>
    <Show when={fields.some((_, i) => invalid(i))}>
      <small role="alert">{props.text("answer_data_incomplete")}</small>
    </Show>
    <Show when={review()}>{value => <ReviewAnswer text={props.text} onDraft={props.onDraft} value={value()} />}</Show>
  </>
}
