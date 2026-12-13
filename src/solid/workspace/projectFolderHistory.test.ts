import { afterEach, expect, it, vi } from "vitest"
import { projectFolderHistory } from "./projectFolderHistory"

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

it("keeps six confirmed paths in MRU order and disambiguates same-name folders", () => {
  const history = projectFolderHistory("https://host.test/api/v1")
  for (let i = 0; i < 8; i++) history.remember("/" + i + "/repo")
  history.remember("/3/repo")
  expect(history.read()).toEqual([3, 7, 6, 5, 4, 2].map((i) => "/" + i + "/repo"))
  history.remove("/3/repo")
  expect(history.read()[0]).toBe("/7/repo")
})

it("isolates Hosts including API path switches in the same browser profile", () => {
  const first = projectFolderHistory("https://host.test/a")
  first.remember("D:/notes")
  for (const backend of ["https://host.test/b", "https://other.test/a", "https://host.test:8443/a"]) {
    const other = projectFolderHistory(backend)
    expect(other.read()).toEqual([])
    other.remember("/srv/notes")
  }
  expect(projectFolderHistory("https://host.test/a").read()).toEqual(["D:/notes"])
})

it("ignores corrupt history and tolerates blocked profile storage", () => {
  const history = projectFolderHistory("test")
  history.remember("/srv/example")
  const key = localStorage.key(0)!
  localStorage.setItem(key, "broken")
  expect(history.read()).toEqual([])
  localStorage.setItem(key, JSON.stringify([null, {}, "relative", "/valid", "/valid"]))
  expect(history.read()).toEqual(["/valid"])
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("unavailable") })
  expect(() => history.remember("/srv/another")).not.toThrow()
})
