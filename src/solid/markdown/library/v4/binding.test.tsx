import { render } from "@solidjs/web"
import { flush } from "solid-js"
import { expect, it } from "vitest"
import { englishMarkdownText } from "../../text"
import type { ComposedValues } from "../../comparisonState"
import { ComposedAnswer } from "./Answer"
import { readComposedBlocks } from "./model"

it.each(["", "0", "3"])("keeps numeric field %s across handoff with correct validity", value => {
  const host = document.createElement("div")
  const blocks = readComposedBlocks([
    { type: "form", title: "Order", source: "answer.data", id: "qty", field: "Count", value: 1,
      fields: [{ type: "number", label: "Count", min: 1 }] },
    { type: "value", label: "Price", expr: ["*", "qty", 5] },
  ])!
  let initial: ComposedValues | undefined
  function mount() {
    const stop = render(() => <ComposedAnswer blocks={blocks} source="sample" complete text={englishMarkdownText}
      transfer={{ initial, save: data => { initial = data } }} />, host)
    flush()
    return stop
  }
  const input = () => host.querySelector("input")!
  const stop = mount()
  input().value = value
  input().dispatchEvent(new Event("input", { bubbles: true }))
  flush()
  stop()
  const dispose = mount()
  try {
    expect(input().value).toBe(value)
    expect(host.querySelector("output")?.textContent).toBe(value === "3" ? "15" : "—")
    host.querySelector("button")!.click()
    flush()
    expect(host.querySelector('[role="alert"]') !== null).toBe(value === "0")
  } finally {
    dispose()
  }
})
