import { For, Show } from "solid-js"
import type { Choice, Output, Slider } from "./model"
import { total, type AnswerState } from "./runtime"
import { uiLanguage } from "@shared/i18n/text"

export function Range(props: { block: Slider; state: AnswerState }) {
  const { block, state } = props
  const current = () => state.read(block)
  return <label class="lu-range" data-ui-block="slider">
    <span><bdi>{block.label}</bdi><strong>{current()}{block.unit}</strong></span>
    <input type="range" min={block.min} max={block.max} step={block.step}
      aria-label={block.label} value={current()} aria-valuetext={current() + (block.unit ?? "")}
      onInput={event => state.write(block, event.currentTarget.valueAsNumber)} />
    <span aria-hidden="true"><small>{block.min}{block.unit}</small><small>{block.max}{block.unit}</small></span>
  </label>
}

export function Options(props: { block: Choice; state: AnswerState }) {
  const { block, state } = props
  const bars = block.type === "bars"
  const peak = Math.max(...block.points.map((_, i) => total(block, i))) || 1
  const share = (n: number) => n / peak * 100 + "%"
  return <div class="lu-options" role="group" aria-label={block.label} data-ui-block={block.type}>
    <div class="lu-label"><bdi>{block.label}</bdi>
      <Show when={block.series}><span class="lu-keys">
        <For each={block.series}>{key => <bdi>{key}</bdi>}</For>
      </span></Show>
    </div>
    <div class={bars ? "lu-bars" : "lu-segments"}>
      <For each={block.points}>{([key, n], i) => {
        const sum = total(block, i())
        const second = block.second?.[i()]
        const detail = block.series ? block.series[0] + " " + n + " · " + block.series[1] + " " + second : undefined
        return <button type="button" aria-pressed={i() === state.read(block) ? "true" : "false"}
          onClick={() => state.write(block, i())} title={detail}>
          <bdi>{key}</bdi>
          <Show when={bars}>
            <span class="lu-track" aria-hidden="true">
              <span style={{ width: share(n) }}>{block.series && n / peak >= .25 && n < 10000 ? n : ""}</span>
              <Show when={second !== undefined}>
                <span style={{ width: share(second!) }}>{second! / peak >= .25 && second! < 10000 ? second : ""}</span>
              </Show>
            </span>
            <strong>{sum}</strong>
            <span class="sr-only">{detail}</span>
          </Show>
        </button>
      }}</For>
    </div>
  </div>
}

export function Result(props: { block: Output; state: AnswerState; unavailable: string }) {
  const { block, state } = props
  const format = new Intl.NumberFormat(uiLanguage(), {
    minimumFractionDigits: block.digits ?? 0, maximumFractionDigits: block.digits ?? 6,
  })
  const value = () => state.output(block)
  return <div class="lu-value" data-ui-block="value">
    <span>{block.label}</span>
    <output aria-label={block.label}>
      <Show when={value() !== null} fallback={<span title={props.unavailable} aria-label={props.unavailable}>—</span>}>
        {block.prefix}{format.format(value()!)}<Show when={block.unit}><small>{block.unit}</small></Show>
      </Show>
    </output>
  </div>
}
