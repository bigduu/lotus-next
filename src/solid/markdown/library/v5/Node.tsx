import { createEffect, createMemo, For, Show } from "solid-js"
import type { MarkdownText } from "../../text"
import { DataView } from "../data"
import type { View } from "./model"
import type { Change, Value } from "./types"

function draw(view: View): Node {
  if (view.type === "#") return document.createTextNode(view.content!)
  const element = document.createElementNS("http://www.w3.org/2000/svg", view.type)
  for (const [name, value] of Object.entries(view.attributes!)) element.setAttribute(name, value)
  element.append(...view.children.map(draw))
  return element
}

function Graphic(props: { view: View }) {
  let holder!: HTMLDivElement
  createEffect(() => props.view, view => { holder.replaceChildren(draw(view)) })
  return <div class="lj-graphic" ref={el => { holder = el }} />
}

// Keep controls mounted by slot and kind so dragging and keyboard focus survive a render.
export function ViewNode(props: { view: View; send(change: Change): void; text: MarkdownText }) {
  const v = () => props.view
  const send = (value?: Value) => props.send({ id: v().id!, value })
  const children = () => <For each={v().children} keyed={false}>{child =>
    <ViewNode view={child()} send={props.send} text={props.text} />
  }</For>
  return <Show when={v().type} keyed>{type => {
    switch (type) {
      case "#": return <>{v().content}</>
      case "svg": return <Graphic view={v()} />
      case "Heading": return <h3 class="lu-heading">{children()}</h3>
      case "Text": return <div class="lu-text">{children()}</div>
      case "Badge": return <span class="lu-badge" data-tone={v().tone}>{children()}</span>
      case "Metric": return <div class="lu-value" data-ui-block="metric">
        <span>{v().label}</span><output>{v().value}<small>{v().unit}</small></output>
      </div>
      case "Button": return <button type="button" class="lj-button" data-ui-block="button" disabled={v().disabled}
        data-tone={v().tone} onClick={() => send()}>{v().label}{children()}</button>
      case "Checkbox": return <label class="lj-check"><input type="checkbox" checked={v().value === true}
        onChange={event => send(event.currentTarget.checked)} />{v().label}</label>
      case "Slider": return <label class="lu-range" data-ui-block="slider">
        <span><bdi>{v().label}</bdi><strong>{v().value}{v().unit}</strong></span>
        <input type="range" min={v().min} max={v().max} step={v().step} aria-label={v().label}
          value={Number(v().value)} onInput={event => send(event.currentTarget.valueAsNumber)} />
        <span><small>{v().min}</small><small>{v().max}</small></span>
      </label>
      case "Tabs": return <div data-ui-block="tabs">
        <Show when={v().label}><div class="lu-label">{v().label}</div></Show>
        <div class="lu-segments"><For each={v().options}>{option =>
          <button type="button" aria-pressed={option === v().value ? "true" : "false"}
            onClick={() => send(option)}>{option}</button>
        }</For></div>
      </div>
      case "Chart": case "Table": {
        // DataView keys its local sorting and selection state by block identity.
        const block = createMemo(() => v().data!, {
          equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
        })
        return <DataView block={block()} text={props.text} />
      }
      default: return <div class={"lu-" + type.toLowerCase()} data-columns={v().cols} data-tone={v().tone}
        style={{ gap: v().gap ? v().gap! / 4 + "rem" : undefined }}>{children()}</div>
    }
  }}</Show>
}
