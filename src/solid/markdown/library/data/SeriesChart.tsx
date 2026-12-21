import { createSignal, For, Show } from "solid-js"
import type { MarkdownText } from "../../text"
import type { NumericBinding } from "./DataView"
import type { Chart } from "./model"

// Scale before computing ranges and totals so opposite finite extremes don't overflow.
function geometry(points: Chart["points"]) {
  const peak = Math.max(...points.map(([, n]) => Math.abs(n))) || 1
  const values = points.map(([, n]) => n / peak)
  const max = Math.max(0, ...values)
  const min = Math.min(0, ...values)
  const range = max - min
  const y = (value: number) => range ? 10 + (max - value) / range * 120 : 70
  const ticks = (range ? [max, min] : [0]).map(value => {
    const amount = value * peak
    const label = String(Number(amount.toPrecision(3)))
    return { label: label.length <= 7 ? label : amount.toExponential(1), y: y(value) }
  })
  const step = 290 / points.length
  const total = values.reduce((sum, n) => sum + Math.abs(n), 0) || 1
  let offset = 0
  const series = points.map(([label, value], i) => {
    const share = values[i] / total * 100
    const point = { label, value, x: 60 + step * (i + .5), y: y(values[i]), share, offset,
      color: "hsl(" + (174 + i * 137.5) % 360 + " 58% 46%)" }
    offset += share
    return point
  })
  return { series, ticks, zero: y(0), step, width: Math.min(62, step * .68) }
}

export function SeriesChart(props: { binding?: NumericBinding; data: Chart; text: MarkdownText }) {
  const { points, kind } = props.data
  const { series, ticks, zero, step, width } = geometry(points)
  const [local, setLocal] = createSignal(0)
  const active = props.binding?.read ?? local
  const setActive = props.binding?.write ?? setLocal
  const selected = () => series[active()]
  const pie = kind === "pie"
  return <>
    <div class="flex flex-wrap items-baseline justify-between gap-2">
      <small>{props.text(`answer_data_${kind}`)}</small>
      <span role="status"><bdi>{selected().label}</bdi> · <strong>{selected().value}</strong>
        <Show when={pie}> · {selected().share.toFixed(1)}%</Show>
      </span>
    </div>
    <svg viewBox="0 0 360 140" class="answer-plot" aria-hidden="true">
      <Show when={pie} fallback={<>
        <For each={ticks}>{tick =>
          <>
            <text x="54" y={tick.y + 4} text-anchor="end" font-size="11" fill="var(--muted-foreground)">{tick.label}</text>
            <line x1="60" x2="352" y1={tick.y} y2={tick.y} stroke="var(--border)" stroke-dasharray="3 4" />
          </>
        }</For>
        <line x1="60" x2="352" y1={zero} y2={zero} stroke="var(--muted-foreground)" />
        <Show when={kind === "line"}>
          <polyline points={series.map(p => p.x + "," + p.y).join(" ")}
            stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round" />
        </Show>
        <For each={series}>{(p, i) =>
          <g fill="currentColor" opacity={i() === active() ? 1 : .58} onPointerEnter={() => setActive(i())}>
            <rect x={p.x - step / 2} width={step} y="0" height="140" fill="transparent" />
            <Show when={kind === "line"} fallback={
              <rect x={p.x - width / 2} width={width} y={Math.min(zero, p.y)} height={Math.abs(zero - p.y)} rx="1" />
            }>
              <circle cx={p.x} cy={p.y} r={i() === active() ? 4.5 : 2.5} />
            </Show>
          </g>
        }</For>
      </>}>
        <For each={series}>{(p, i) =>
          <circle cx="180" cy="70" r="50" fill="none" transform="rotate(-90 180 70)"
            stroke={p.color} stroke-width={active() === i() ? 32 : 24}
            pathLength="100" stroke-dasharray={p.share + " 100"} stroke-dashoffset={-p.offset}
            onPointerEnter={() => setActive(i())} />
        }</For>
      </Show>
    </svg>
    <div class="answer-legend">
      <For each={series}>{(p, i) =>
        <button type="button" aria-pressed={i() === active() ? "true" : "false"} onClick={() => setActive(i())}>
          <Show when={pie}><span aria-hidden="true" style={{ background: p.color }} /></Show>
          <bdi>{p.label}</bdi><strong>{p.value}</strong>
        </button>
      }</For>
    </div>
  </>
}
