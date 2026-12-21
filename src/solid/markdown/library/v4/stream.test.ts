import { expect, it } from "vitest"
import { streamingLayout } from "./stream"

const start = '{ "version": 4,\n"blocks": ['
const heading = JSON.stringify({ type: "heading", text: 'A "} \\ ]' })

it("emits only complete outer objects for every prefix, even around quotes, arrays and braces", () => {
  const container = JSON.stringify({ type: "box", children: [JSON.parse(heading), { type: "divider" }] })
  const next = ", " + container
  expect(streamingLayout(start)).toBe("")
  for (let i = 1; i < heading.length; i++) expect(streamingLayout(start + heading.slice(0, i))).toBe("")
  for (let i = 0; i < next.length; i++) {
    expect(streamingLayout(start + heading + next.slice(0, i))).toBe(start + heading + "]}")
  }
  for (const tail of ["", "]", "]}", " ]\n}\n`", " ]\n}\n``", "]}\n~~"]) {
    expect(streamingLayout(start + heading + next + tail)).toBe(start + heading + next + "]}")
  }
})

it("rejects other envelopes, invalid separators and oversized input", () => {
  for (const input of [start.replace("4", "3"), start.replace("4", "40"), start.replace("blocks", "bad"),
    start + heading + "{}", start + heading + ",]", start + heading + "]},",
    start + heading + '],"extra":4}', start + heading + " ".repeat(32768)]) {
    expect(streamingLayout(input)).toBeNull()
  }
})
