import { expect, it } from "vitest"
import { boardLaunch, dubhiveTarget } from "./dubhiveTarget"

it("only opens scoped runtime links for the selected project", () => {
  const target = "8ebfab0a-e4e4-4eec-87ec-83ae6b98010a"
  const device = "18c9c155-b99a-4de6-86ec-0d1d118e3fd2"
  const suffix = "/?project=" + target + "&view=devices&device=" + device
  const link = (target_url: string) => dubhiveTarget({
    profile: "", name: "Station", device_id: "local", target_name: "Design",
    target_id: target, target_url, projects: [],
  })
  for (const origin of ["https://hub.example", "http://127.0.0.1:4317"]) {
    expect(link(origin + suffix)).toBe(origin + suffix)
  }
  for (const origin of ["javascript:noop", "https://user@hub.example", "http://hub.example", "file:///tmp"]) {
    expect(link(origin + suffix)).toBe("")
  }
  expect(link("https://hub.example" + suffix + "&next=other")).toBe("")
  expect(link("https://hub.example" + suffix.replace(target, device))).toBe("")
})

it("opens a one-time native board only on the dedicated loopback port", () => {
  const base = "http://127.0.0.1:8081"
  const url = "http://127.0.0.1:49230"
  const code = "8140032c-4182-4c95-b2d9-e83ebf78fba7"
  expect(boardLaunch({ url, code }, base, false).href).toBe(url + "/lotus-launch.html#" + code)
  expect(boardLaunch({ url, code }, "tauri://localhost/", false).origin).toBe(url)
  for (const bad of [base, url + "/path", "http://localhost:49230", "https://remote.example:8080", url + "#token"]) {
    expect(() => boardLaunch({ url: bad, code }, base, false)).toThrow()
  }
  expect(() => boardLaunch({ url, code: code + "&extra" }, base, false)).toThrow()
})
