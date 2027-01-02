import { createSignal, flush } from "solid-js"
import { render } from "@solidjs/web"
import { expect, it, vi } from "vitest"
import { LazySearchablePicker } from "./LazySearchablePicker"

vi.mock("./searchable-picker", () => { throw new Error("Picker download failed") })

it("keeps disabled state and the current value when search cannot load", async () => {
  const container = document.body.appendChild(document.createElement("div"))
  const [value, setValue] = createSignal("missing")
  const [disabled, setDisabled] = createSignal(true)
  const [options, setOptions] = createSignal([{ label: "First", value: "a" }, { label: "Second", value: "b" }])
  const onSelect = vi.fn()
  const dispose = render(() => <LazySearchablePicker label="All sessions" searchLabel="Search sessions"
    options={options()} value={value()} disabled={disabled()} onSelect={onSelect} />, container)
  try {
    await vi.waitFor(() => {
      flush()
      expect(container.querySelector("select")).not.toBeNull()
    })
    const select = container.querySelector("select")!
    expect(select.disabled).toBe(true)
    expect(select.value).toBe("missing")
    expect(select.selectedOptions[0].disabled).toBe(true)
    setDisabled(false)
    setValue("b")
    flush()
    expect(select.disabled).toBe(false)
    expect(select.value).toBe("b")
    expect(select.options).toHaveLength(2)
    expect(onSelect).not.toHaveBeenCalled()
    select.value = "a"
    select.dispatchEvent(new Event("change", { bubbles: true }))
    expect(onSelect).toHaveBeenCalledWith("a")
    expect(select.value).toBe("b")
    setOptions([])
    flush()
    expect(select.disabled).toBe(true)
    expect(onSelect).toHaveBeenCalledTimes(1)
  } finally {
    dispose()
    container.remove()
  }
})
