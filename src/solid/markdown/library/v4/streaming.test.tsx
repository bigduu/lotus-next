import { render } from "@solidjs/web"
import { createSignal, flush, For } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { AssistantMarkdown } from "../../AssistantMarkdown"
import { ComparisonHandoff, createComparisonHandoff } from "../../comparisonState"
// Compile the real lazy module before timing interaction, including on cold CI workers.
import "./Answer"

const header = '```lotus-ui\n{"version":4,"blocks":['
const slider = '{"type":"slider","id":"count","label":"Count","min":1,"max":10,"step":1,"value":3}'
const heading = '{"type":"heading","text":"Example"}'
const tail = "]}\n```"
const first = header + slider
const both = first + "," + heading
const mounted: (() => void)[] = []

beforeEach(() => vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true }))))
afterEach(() => {
  for (const stop of mounted.splice(0)) stop()
  vi.unstubAllGlobals()
})

async function mount() {
  const host = document.body.appendChild(document.createElement("div"))
  const [source, setSource] = createSignal(first)
  const [active, setActive] = createSignal(true)
  const [id, setId] = createSignal("live")
  const before = { id: "user", role: "user" as const, content: "Count", createdAt: "" }
  const [sessionId, setSession] = createSignal("session")
  const messages = [before]
  const handoff = createComparisonHandoff(() => ({ currentSessionId: sessionId(), messages }))
  const dispose = render(() => (
    <ComparisonHandoff value={handoff}>
      <For each={[id()]}>{row =>
        <AssistantMarkdown messageId={row} isStreaming={active()}>{source()}</AssistantMarkdown>
      }</For>
    </ComparisonHandoff>
  ), host)
  mounted.push(() => { dispose(); host.remove() })
  const range = () => host.querySelector<HTMLInputElement>('input[type="range"]')
  await vi.waitFor(() => {
    flush()
    expect(range()).toBeTruthy()
  }, { timeout: 5000 })
  const input = range()!
  input.value = "8"
  input.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
  return {
    host, range, input, setSession,
    update(next: string, streaming = true) {
      setSource(next)
      setActive(streaming)
      flush()
    },
    replace(next: string, row: string, session = "session") {
      setSession(session)
      messages[1] = { ...before, id: row, content: next }
      setId(row)
      setActive(false)
      setSource(next)
      flush()
    },
  }
}

it("keeps the mounted input across unfinished siblings, closure and later prose", async () => {
  const view = await mount()
  for (const suffix of [",", ',{"type":"head', "," + heading, "," + heading + "]}\n``", "," + heading + tail]) {
    view.update(first + suffix)
    expect(view.range()).toBe(view.input)
    expect(view.input.value).toBe("8")
  }
  view.update(both + tail + "\n\nMore", false)
  expect(view.range()).toBe(view.input)
  expect(view.input.value).toBe("8")
  expect(view.host.textContent).toContain("Example")
  expect(view.host.textContent).toContain("More")
})

it("resets on earlier edits, and falls back to code on interruption or invalid closure", async () => {
  const view = await mount()
  view.update(first.replace("Count", "Quantity"))
  expect(view.range()).not.toBe(view.input)
  expect(view.range()?.value).toBe("3")
  for (const source of [first, both + "]}", first + ',{"type":"not-supported"}' + tail]) {
    view.update(source, false)
    expect(view.range()).toBeNull()
    expect(view.host.querySelector("pre")?.textContent).toContain(slider)
  }
})

it("holds host blocks back until a real fence closes", async () => {
  const view = await mount()
  const source = first + ',{"type":"approval","source":"session.approval"}'
  const approval = () => view.host.querySelector('[data-ui-block="approval"]')
  view.update(source + "]}\n``")
  expect(view.range()).toBe(view.input)
  expect(approval()).toBeNull()
  view.update(source + tail)
  expect(view.range()).toBe(view.input)
  expect(approval()).toBeTruthy()
})

it("hands choices made before closure to the replacement history row once", async () => {
  const view = await mount()
  view.update(both + tail)
  view.replace(both + tail, "saved")
  expect(view.range()).not.toBe(view.input)
  expect(view.range()?.value).toBe("8")
  view.replace(both + tail, "retry")
  expect(view.range()?.value).toBe("3")
})

it("does not hand off to a different session", async () => {
  const view = await mount()
  view.update(both + tail)
  view.replace(both + tail, "other", "different")
  expect(view.range()?.value).toBe("3")
})

it.each([first + tail, "No controls", "Summary\n\n" + both + tail])(
  "does not restore an old fence in a retry after a different answer (%#)", async changed => {
    const view = await mount()
    view.update(both + tail)
    view.replace(changed, "changed")
    if (view.range()) expect(view.range()?.value).toBe("3")
    view.replace(both + tail, "retry")
    expect(view.range()?.value).toBe("3")
  },
)

it("keeps distinct lines of the first saved answer eligible for their own choices", async () => {
  const view = await mount()
  const source = both + tail + "\n\n" + both + tail
  const inputs = () => Array.from(view.host.querySelectorAll<HTMLInputElement>('input[type="range"]'))
  view.update(source)
  const second = inputs()[1]
  second.value = "6"
  second.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
  view.replace(source, "saved")
  expect(inputs().map(input => input.value)).toEqual(["8", "6"])
  view.replace(source, "retry")
  expect(inputs().map(input => input.value)).toEqual(["3", "3"])
})

it("resets even when two sessions share the same live row ID and source", async () => {
  const view = await mount()
  view.setSession("other")
  flush()
  expect(view.range()?.value).toBe("3")
})
