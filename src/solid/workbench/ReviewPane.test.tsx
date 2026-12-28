import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { groupSessionFileChanges } from "@/lib/sessionFileChanges"
import { ReviewPane } from "./ReviewPane"

vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  return {
    Check: Icon, ChevronDown: Icon, ChevronLeft: Icon, ChevronRight: Icon,
    ChevronsLeft: Icon, ChevronsRight: Icon, Search: Icon, CornerDownLeft: Icon, GitBranch: Icon,
    Columns2: Icon, FileDiff: Icon, Rows3: Icon, WrapText: Icon,
  }
})

const observers = new Set<() => void>()
const disposers = new Set<() => void>()
const scrollToFile = vi.fn()
const originalScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView")
let width = 400

beforeEach(() => {
  width = 400
  HTMLElement.prototype.scrollIntoView = scrollToFile
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(performance.now()); return 1 })
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ width }) as DOMRect)
  vi.stubGlobal("ResizeObserver", class {
    constructor(private notify: () => void) { observers.add(notify) }
    observe() {}
    disconnect() { observers.delete(this.notify) }
  })
})

afterEach(() => {
  for (const dispose of disposers) dispose()
  disposers.clear()
  observers.clear()
  if (originalScroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", originalScroll)
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView")
})

const workspace = "/workspace"
const grouped = groupSessionFileChanges([
  { id: "a-first", payload: { operation: "edit", file_path: `${workspace}/src/a.ts`, diff: {
    unified: "--- /workspace/src/a.ts\n+++ /workspace/src/a.ts\n@@ -1 +1,2 @@\n-old a\n+new a\n+more a",
  } } },
  { id: "b-first", payload: { operation: "edit", file_path: `${workspace}/src/b.ts`, diff: { unified: "+only b" } } },
  { id: "a-next", payload: { operation: "edit", file_path: `${workspace}/src/a.ts`, diff: { unified: "@@ -3 +3,2 @@\n+later a" } } },
])

function mount(groups = grouped, target?: string, changeId?: string) {
  const host = document.body.appendChild(document.createElement("div"))
  const [file, selectFile] = createSignal(target)
  const [change, selectChange] = createSignal(changeId)
  const [request, repeat] = createSignal(0)
  const [session, setSession] = createSignal("review-session")
  const [files, refresh] = createSignal(groups)
  // Only geometry is simulated. The disclosure, buttons and diff rows are real.
  const dispose = render(() => <ReviewPane sessionId={session()} groups={files()} workspace={workspace}
    targetFile={file()} targetChange={change()} request={request()} />, host)
  disposers.add(() => { dispose(); host.remove() })
  flush()
  return {
    host,
    disclosures: () => [...host.querySelectorAll("details")],
    select(path: string, edit?: string) { selectFile(path); selectChange(edit); repeat(n => n + 1); flush() },
    refresh(next: typeof grouped) { refresh(next); flush() },
    switchSession() { setSession("other"); selectFile(undefined); flush() },
  }
}

const edits = (path: (n: number) => string) => groupSessionFileChanges(Array.from({ length: 300 }, (_, i) => ({
  id: `edit-${i + 1}`,
  payload: { operation: "edit", file_path: `${workspace}/${path(i + 1)}`, diff: { unified: `+edit ${i + 1}` } },
})))

function openFileList(host: HTMLElement) {
  const button = host.querySelector<HTMLButtonElement>("button[aria-expanded=false]")!
  expect(button.textContent).toContain("切换文件")
  button.click()
  flush()
  expect(button.getAttribute("aria-expanded")).toBe("true")
}

it("keeps one file open in a large review through refreshes, repeated handoffs and a session switch", () => {
  const groups = edits(n => `src/file-${n}.ts`)
  const { host, disclosures, select, refresh, switchSession } = mount(groups)
  const selected = () => host.querySelector("button.inspector-file[aria-current=true]")?.getAttribute("data-file-id")
  const current = () => host.querySelector("details[open] section")?.textContent
  expect(disclosures()).toHaveLength(1)
  expect(host.querySelectorAll("button.inspector-file")).toHaveLength(4)
  expect(host.textContent).toContain("300 个文件")
  expect(host.textContent).not.toContain("全部折叠")
  expect(current()).toContain("edit 300")
  expect(selected()).toBe(groups[299].id)
  select(groups[125].filePath)
  expect(selected()).toBe(groups[125].id)
  expect(current()).toContain("edit 126")
  expect(host.querySelector("button.inspector-file")?.closest("[hidden]")).not.toBeNull()
  openFileList(host)
  expect(host.querySelector("button.inspector-file")?.closest("[hidden]")).toBeNull()
  const row = host.querySelector<HTMLButtonElement>("button.inspector-file:not([aria-current=true])")!
  const chosen = row.getAttribute("data-file-id")
  row.click()
  flush()
  expect(selected()).toBe(chosen)
  const path = host.querySelector("details[open] summary span[title]")?.getAttribute("title")
  expect(path).toBe(groups.find(group => group.id === chosen)?.filePath)
  refresh([...groups].reverse().map(group => ({ ...group })))
  expect(host.querySelector("details[open] summary span[title]")?.getAttribute("title")).toBe(path)
  refresh(groups.filter(group => group.id !== groups[125].id))
  expect(host.querySelector("details[open] summary span[title]")?.getAttribute("title")).toBe(path)
  refresh([...groups].reverse())
  expect(host.querySelector("details[open] summary span[title]")?.getAttribute("title")).toBe(path)
  select(groups[125].filePath)
  expect(selected()).toBe(groups[125].id)
  expect(current()).toContain("edit 126")
  select(groups[202].id)
  expect(current()).toContain("edit 203")
  switchSession()
  expect(selected()).toBe(groups[0].id)
  expect(current()).toContain("edit 1")
  expect(disclosures()).toHaveLength(1)
  expect(scrollToFile).not.toHaveBeenCalled()
})

it("resets the active edit page when the next session has the same file ID", () => {
  const groups = [...edits(n => `file-${n}.ts`), ...edits(() => "long.ts")]
  const { host, switchSession } = mount(groups)
  host.querySelector<HTMLButtonElement>('button[aria-label="最早的修改"]')!.click()
  flush()
  expect(host.querySelector("details section")?.textContent).toContain("1 / 300")
  switchSession()
  expect(host.querySelector("details section")?.textContent).toContain("291 / 300")
})

it("keeps manual choices when crossing the inline file limit in either direction", async () => {
  const groups = edits(n => `file-${n}.ts`).slice(0, 9)
  const inline = groups.slice(0, 8)
  const { host, disclosures, refresh, select, switchSession } = mount(inline, groups[0].id)
  disclosures()[3].querySelector("summary")!.click()
  await vi.waitFor(() => {
    flush()
    expect(disclosures()[3].querySelector("section")?.textContent).toContain("edit 4")
  })
  refresh(groups)
  expect(disclosures()).toHaveLength(1)
  expect(host.querySelector("details[open] section")?.textContent).toContain("edit 4")
  openFileList(host)
  host.querySelector<HTMLButtonElement>(`button[data-file-id="${groups[2].id}"]`)!.click()
  flush()
  refresh(inline)
  expect(disclosures()).toHaveLength(8)
  expect(host.querySelector("details[open] section")?.textContent).toContain("edit 3")
  select(groups[0].id)
  refresh(groups)
  expect(host.querySelector("details[open] section")?.textContent).toContain("edit 1")
  switchSession()
  expect(host.querySelector("details[open] section")?.textContent).toContain("edit 9")
})

it("anchors an older page by edit ID as history arrives and follows new edits on the latest page", () => {
  const [group] = edits(() => "long.ts")
  const history = (from: number, to: number) => [{ ...group, changes: group.changes.slice(from, to) }]
  const { host, refresh } = mount(history(103, 253), group.id)
  host.querySelector<HTMLButtonElement>('button[aria-label="上一页"]')!.click()
  flush()
  expect(host.querySelector("section")?.textContent).toContain("edit 234")
  refresh(history(0, 253))
  expect(host.querySelector('section[aria-label="long.ts 第 234 次修改"]')?.textContent).toContain("edit 234")
  expect(host.querySelectorAll("section")).toHaveLength(10)
  host.querySelector<HTMLButtonElement>('button[aria-label="最新的修改"]')!.click()
  flush()
  expect(host.querySelector("section:last-child")?.textContent).toContain("edit 253")
  refresh([group])
  expect(host.querySelector("section:last-child")?.textContent).toContain("edit 300")
})

it("opens and highlights the requested author's patch when several agents edited the same file", () => {
  const [group] = edits(() => "shared.ts")
  const shared = { ...group, changes: group.changes.slice(0, 30).map((change, index) => ({
    ...change,
    source: { sessionId: `child-${index + 1}`, title: index === 0 ? "Migration" : `Worker ${index + 1}`, separateFileLocation: false },
  })) }
  const { host, select } = mount([...edits(n => `file-${n}.ts`).slice(0, 8), shared], shared.id, "edit-12")
  const selected = () => host.querySelector("section[aria-current=true]")?.textContent
  const choose = (term: string) => {
    const input = host.querySelector<HTMLInputElement>("input[type=search]")!
    input.value = term
    input.dispatchEvent(new Event("input", { bubbles: true }))
    flush()
    host.querySelector<HTMLButtonElement>("button.inspector-file")!.click()
    flush()
  }
  expect(selected()).toContain("edit 12")
  host.querySelector<HTMLButtonElement>('button[aria-label="最新的修改"]')!.click()
  flush()
  expect(selected()).toBeUndefined()
  select(shared.id, "edit-12")
  expect(selected()).toContain("edit 12")
  openFileList(host)
  choose("Migration")
  expect(selected()).toContain("Migration")
  expect(host.querySelector("section")?.textContent).toContain("1 / 30")
  choose("child-24")
  expect(selected()).toContain("edit 24")
  expect(scrollToFile.mock.contexts.at(-1)).toBe(host.querySelector("section[aria-current=true]"))
  choose("shared.ts")
  expect(selected()).toBeUndefined()
  expect(host.querySelector("section:last-child")?.textContent).toContain("edit 30")
  select(shared.id, "edit-12")
  expect(selected()).toContain("edit 12")
})

it("opens an incoming handoff when child history arrives and falls back if the file later disappears", () => {
  const groups = edits(n => `file-${n}.ts`)
  const { host, refresh } = mount(groups.slice(1), groups[0].id)
  const current = () => host.querySelector("details[open] summary span[title]")?.getAttribute("title")
  expect(current()).toBe(groups[299].filePath)
  refresh(groups)
  expect(current()).toBe(groups[0].filePath)
  refresh(groups.slice(1))
  expect(current()).toBe(groups[299].filePath)
})

it("keeps filtered page selection during live updates and clears filters on an external request", () => {
  const groups = edits(n => `file-${n}.ts`)
  const { host, refresh, select } = mount(groups)
  const search = host.querySelector<HTMLInputElement>("input[type=search]")!
  search.value = "file-29"
  search.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
  host.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')!.click()
  flush()
  const row = host.querySelector<HTMLButtonElement>("button.inspector-file")!
  expect(row.textContent).toContain("file-295.ts")
  row.click()
  flush()
  refresh(groups.map(group => ({ ...group })))
  expect(search.value).toBe("file-29")
  expect(host.querySelector("button.inspector-file[aria-current=true]")?.textContent).toContain("file-295.ts")
  expect(host.querySelector("details[open] section")?.textContent).toContain("edit 295")
  select(groups[53].id)
  expect(search.value).toBe("")
  expect(host.querySelector("button.inspector-file[aria-current=true]")?.textContent).toContain("file-54.ts")
})

it("pages through one long history in order and invalidates review marks for changes outside the visible page", () => {
  const groups = edits(() => "long.ts")
  const { host, refresh } = mount(groups)
  const labels = () => [...host.querySelectorAll("section")].map(section => section.getAttribute("aria-label"))
  const click = (label: string) => {
    host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click()
    flush()
  }
  expect(labels()).toHaveLength(10)
  expect(labels()[0]).toBe("long.ts 第 291 次修改")
  expect(labels().at(-1)).toBe("long.ts 第 300 次修改")
  expect(host.textContent).toContain("291–300 / 300")
  const scroll = host.querySelector<HTMLElement>("[data-review-scroll]")!
  scroll.scrollTop = 480
  click("上一页")
  expect(scroll.scrollTop).toBe(0)
  expect(labels().at(-1)).toBe("long.ts 第 290 次修改")
  click("最早的修改")
  expect(labels()[0]).toBe("long.ts 第 1 次修改")
  click("下一页")
  expect(labels()[0]).toBe("long.ts 第 11 次修改")
  click("最新的修改")
  expect(host.querySelector("section:last-child")?.textContent).toContain("edit 300")
  host.querySelector<HTMLButtonElement>(".review-mark")!.click()
  flush()
  expect(host.textContent).toContain("已看 1 / 1")
  const [group] = groups
  const [first, ...rest] = group.changes
  refresh([{ ...group, changes: [{ ...first, payload: { ...first.payload, diff: { unified: "+updated" } } }, ...rest] }])
  expect(host.textContent).not.toContain("已看 1 / 1")
  expect(host.textContent).not.toContain("updated")
  refresh([{ ...group, truncated: true }])
  expect(host.querySelector(".review-mark")).toBeNull()
})

it("groups repeated changes, keeps the full path title and opens only the most recent file", () => {
  const { host, disclosures } = mount()
  const [older, latest] = disclosures()
  expect(disclosures()).toHaveLength(2)
  expect(older.querySelector("summary")?.textContent).toContain("src/b.ts")
  expect(older.open).toBe(false)
  expect(older.textContent).not.toContain("only b")
  expect(latest.querySelector("summary span[title]")?.getAttribute("title")).toBe("/workspace/src/a.ts")
  expect(latest.querySelector("summary")?.textContent).toContain("src/a.ts")
  expect(latest.querySelector("summary")?.textContent).toContain("2 次修改")
  expect(latest.querySelector("summary")?.textContent).toContain("+3")
  expect(latest.querySelector("summary")?.textContent).toContain("−1")
  expect(latest.open).toBe(true)
  expect(host.textContent).toContain("2 个文件")
  const patches = [...latest.querySelectorAll("section")]
  expect(patches.map((patch) => patch.getAttribute("aria-label"))).toEqual([
    "src/a.ts 第 1 次修改", "src/a.ts 第 2 次修改",
  ])
  expect(patches[0].textContent).toContain("old a")
  expect(patches[1].textContent).toContain("later a")
  expect(patches.every((patch) => !patch.textContent?.includes("/workspace/src/a.ts"))).toBe(true)
})

it("opens the file requested by a Review handoff and keeps other details unmounted", () => {
  const view = mount(grouped, "/workspace/src/b.ts")
  const [selected, recent] = view.disclosures()
  expect(selected.open).toBe(true)
  expect(selected.querySelector("summary")?.getAttribute("aria-current")).toBe("true")
  expect(selected.textContent).toContain("only b")
  expect(recent.open).toBe(false)
  expect(recent.querySelector("section")).toBeNull()
  view.select(grouped[1].id)
  expect(recent.open).toBe(true)
  expect(selected.querySelector("summary")?.hasAttribute("aria-current")).toBe(false)
  expect(recent.querySelector("summary")?.getAttribute("aria-current")).toBe("true")
  expect(recent.textContent).toContain("later a")
  expect(scrollToFile).toHaveBeenCalledWith({ block: "start" })
})

it("collapses and expands all files and reopens the requested one after a collapse", () => {
  const { host, disclosures, select } = mount()
  const click = (name: string) => {
    const button = [...host.querySelectorAll("button")].find(button => button.textContent === name)!
    button.click()
    flush()
  }
  click("全部折叠")
  expect(disclosures().every(file => !file.open && !file.querySelector("section"))).toBe(true)
  click("全部展开")
  expect(disclosures().every(file => file.open && file.querySelector("section"))).toBe(true)
  click("全部折叠")
  select("/workspace/src/b.ts")
  expect(disclosures().map(file => file.open)).toEqual([true, false])
})

it("keeps a manual collapse across history refreshes and resets it for another session", async () => {
  const host = document.body.appendChild(document.createElement("div"))
  const [session, setSession] = createSignal("one")
  const [groups, refresh] = createSignal(grouped)
  const dispose = render(() => <ReviewPane sessionId={session()} groups={groups()} />, host)
  disposers.add(() => { dispose(); host.remove() })
  flush()
  host.querySelector<HTMLElement>("details[open] summary")!.click()
  await vi.waitFor(() => {
    flush()
    expect(host.querySelector("section")).toBeNull()
    expect(host.textContent).toContain("全部展开")
  })
  refresh(grouped.map(group => ({ ...group })))
  flush()
  expect(host.querySelector("details[open]")).toBeNull()
  setSession("two")
  flush()
  expect(host.querySelector("details[open] summary")?.textContent).toContain("src/a.ts")
})

it("uses unified diff in a narrow disclosure and enables comparison only at a usable width", () => {
  const { disclosures } = mount()
  const latest = disclosures()[1]
  const compare = () => [...latest.querySelectorAll("button")].find((button) => button.textContent === "对照")!
  expect(compare().disabled).toBe(true)
  expect(compare().title).toContain("展开面板")
  expect(latest.querySelector('[role="table"]')).not.toBeNull()

  width = 720
  for (const resize of observers) resize()
  flush()
  expect(compare().disabled).toBe(false)
  compare().click()
  flush()
  expect(latest.querySelector("table")).not.toBeNull()

  width = 400
  for (const resize of observers) resize()
  flush()
  expect(compare().disabled).toBe(true)
  expect(latest.querySelector("table")).toBeNull()
  expect(latest.querySelector('[role="table"]')).not.toBeNull()
})

it("shows no file disclosures when the session has no reviewed changes", () => {
  const view = mount([])
  expect(view.disclosures()).toHaveLength(0)
  expect(view.host.textContent).toContain("当前会话还没有文件变更。")
})

it("keeps excerpts inert, includes the correct file in a handoff and scopes marks to a session and revision", () => {
  const host = document.body.appendChild(document.createElement("div"))
  const [id, setId] = createSignal("one")
  const [replacement, setReplacement] = createSignal("<img src=x>")
  const onDiscuss = vi.fn()
  const groups = () => groupSessionFileChanges([{
    id: "edit", payload: { operation: "Edit", file_path: "guide.txt",
      diff: { unified: "@@ -1 +1 @@\n-old\n+" + replacement() } },
  }])
  const dispose = render(() => <ReviewPane sessionId={id()} groups={groups()} onDiscuss={onDiscuss} />, host)
  disposers.add(() => { dispose(); host.remove() })
  const click = (name: string) => {
    ;[...host.querySelectorAll("button")].find(button => button.textContent === name)!.click()
    flush()
  }
  flush()
  expect(host.querySelector("section")?.textContent).toContain("<img src=x>")
  expect(host.querySelector("img")).toBeNull()
  click("修改前")
  expect(host.querySelector("section")?.textContent).toContain("old")
  click("差异")
  expect(host.querySelector('[role="table"]')).not.toBeNull()
  click("带回对话")
  expect(onDiscuss).toHaveBeenCalledWith("one", expect.objectContaining({ filePath: "guide.txt" }))
  click("标为已看")
  expect(host.textContent).toContain("已看 1 / 1")
  setReplacement("updated")
  flush()
  expect(host.textContent).toContain("标为已看")
  expect(host.textContent).not.toContain("已看 1 / 1")
  click("标为已看")
  setId("two")
  flush()
  expect(host.textContent).not.toContain("已看 1 / 1")
})
