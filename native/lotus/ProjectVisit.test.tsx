import { expect, test } from "nsh/test"
import { api, inspection, manager, runner, start, work, worker } from "./ProjectParityNetwork"

const fixture = "./ProjectVisitFixture.tsx"

for (const stage of ["owner", "connecting", "focus"]) {
  test("a project login replacement survives a workbench change of " + stage, async () => {
    const app = await start({}, "zh-CN", 580, fixture)
    await app.press("id:work")
    await app.waitFor("id:ticket-w")
    if (stage !== "focus") {
      await app.press("id:" + stage)
      await app.waitUntil(() => !app.count("id:work-refresh"))
    }
    const reads = () => app.requests().filter(r => r.url === manager).length
    const before = reads()
    await app.press("id:replace-login")
    await app.waitFor("text:Login 1")
    await app.press("id:" + stage)
    await app.waitUntil(() => !!app.count("id:project-reconnect") || reads() > before)
    expect(reads()).toBe(before)
    expect(app.count("id:work-refresh") + app.count("id:ticket-w")).toBe(0)
    await app.press("id:project-reconnect")
    await app.waitFor(stage === "focus" ? "id:work-back" : "id:ticket-w")
    expect(reads()).toBe(before + 1)
    await app.press("id:replace-login")
    await app.waitFor("text:Login 2")
    expect(app.count("id:work-refresh")).toBe(0)
    expect(app.count("id:project-reconnect")).toBe(1)
  })
}

test("a project login replacement removes inspector shortcuts until an explicit new admission", async () => {
  const app = await start({}, "zh-CN", 580, fixture)
  await app.press("id:manager")
  await app.waitFor("id:manager-worker-one")
  await app.press("id:replace-login")
  await app.waitFor("text:Login 1")
  if (app.count("id:manager-ticket-w")) await app.press("id:manager-ticket-w")
  expect(app.count("text:Opened w")).toBe(0)
  expect(app.count("id:manager-worker-one") + app.count("id:manager-board") + app.count("id:manager-ticket-w")).toBe(0)
  await app.press("id:manager-reconnect")
  await app.waitFor("id:manager-worker-one")
  await app.press("id:manager-ticket-w")
  await app.waitFor("text:Opened w")
})

test("a project login replacement prevents navigation on an old worker lookup", async () => {
  const app = await start({ [worker]: { body: { session: runner }, delay: 1500 } }, "zh-CN", 580, fixture)
  await app.press("id:manager")
  await app.waitFor("id:manager-worker-one")
  await app.press("id:manager-worker-one")
  const reads = () => app.requests().filter(r => r.url === worker).length
  await app.waitUntil(() => reads() === 1)
  await app.press("id:replace-login")
  await app.waitFor("text:Login 1")
  if (app.count("id:manager-reconnect")) await app.press("id:manager-reconnect")
  await app.wait(1700)
  expect(app.count("text:Selected one")).toBe(0)
  expect(reads()).toBe(1)
  await app.waitFor("id:manager-worker-one")
})

test("a replacement login cannot send the previous account's reply after a delayed ticket inspection", async () => {
  let reads = 0, released = false, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const app = await start({
    ["POST " + work + "inspect"]: async () => {
      if (++reads === 2) {
        await gate
        released = true
      }
      return { body: inspection }
    },
    ["POST " + work + "requests/respond"]: r => ({
      body: { operation_id: JSON.parse(r.body!).operation_id, principal: "user:owner", committed_seq: 5 },
    }),
  }, "zh-CN", 580, fixture)
  const writes = () => app.requests().filter(r => r.url === work + "requests/respond")
  await app.press("id:work")
  await app.waitFor("id:ticket-w")
  await app.press("id:ticket-w")
  await app.waitFor("id:work-answer-r")
  await app.press("id:work-answer-r")
  await app.type("id:work-answer", "private reply")
  await app.press("id:confirm")
  try {
    await app.waitUntil(() => reads === 2)
    expect(app.enabled("id:work-answer")).toBe(false)
    await app.keyboard.press("mod+j")
    await app.waitFor("text:Login 1")
  } finally {
    release()
  }
  await app.waitUntil(() => released)
  await app.waitUntil(() => writes().length > 0 || !!app.count("id:project-reconnect"))
  expect(writes().length).toBe(0)
  expect(app.count("id:work-back") + app.count("id:work-answer")).toBe(0)
  await app.press("id:project-reconnect")
  await app.waitFor("id:ticket-w")
  await app.press("id:ticket-w")
  await app.waitFor("id:work-answer-r")
  await app.press("id:work-answer-r")
  await app.waitFor("id:work-answer")
  expect(app.value("id:work-answer")).toBe("")
  await app.type("id:work-answer", "new reply")
  await app.press("id:confirm")
  await app.waitFor("text:已提交，请刷新查看结果。")
  expect(writes().length).toBe(1)
  expect(JSON.parse(writes()[0].body!).decision).toEqual({ kind: "question", answer: "new reply" })
})

async function dock(tab: string) {
  const app = await start({
    [api + "task/manager"]: { body: { session_id: "manager", items: [] } },
  }, "zh-CN", 1000, "./ProjectVisitDockFixture.tsx")
  const content = tab === "details" ? "id:manager-worker-one" : "id:ticket-w"
  const resume = tab === "details" ? "id:inspector-reconnect" : "id:project-reconnect"
  const reads = () => app.requests().filter(r => r.url === work + "project-board").length
  await app.waitFor("id:" + tab)
  return { app, content, resume, reads }
}

for (const [tab, pause] of [["details", "connecting"], ["details", "owner"], ["details", "info"], ["work", "info"]]) {
  test("a hidden project dock cannot reopen itself on another login: " + tab + " " + pause, async () => {
    const { app, content, resume, reads } = await dock(tab)
    await app.press("id:" + tab)
    await app.waitFor(content)
    const before = reads()
    await app.press("id:" + pause)
    await app.waitUntil(() => !app.count(content))
    await app.press("id:replace-login")
    await app.waitFor("text:Replaced")
    expect(app.count(resume)).toBe(0)
    await app.press("id:" + pause)
    await app.waitUntil(() => !!app.count(resume) || reads() > before)
    expect(reads()).toBe(before)
    expect(app.count(content)).toBe(0)
    await app.press(resume)
    await app.waitFor(content)
    expect(reads()).toBe(before + 1)
  })
}

for (const tab of ["details", "work"]) {
  test("a hidden project dock waits for its first available account: " + tab, async () => {
    const { app, content, resume, reads } = await dock(tab)
    await app.press("id:info")
    await app.press("id:" + tab)
    await app.waitFor("id:right-panel")
    await app.press("id:replace-login")
    await app.waitFor("text:Replaced")
    expect(app.count(resume) + reads()).toBe(0)
    await app.press("id:info")
    await app.waitFor(content)
    expect(app.count(resume)).toBe(0)
    expect(reads()).toBe(1)
  })

  test("a hidden project dock can return to the original login after a short gap: " + tab, async () => {
    const { app, content, resume, reads } = await dock(tab)
    await app.press("id:" + tab)
    await app.waitFor(content)
    await app.press("id:info")
    await app.waitUntil(() => !app.count(content))
    await app.press("id:info")
    await app.waitFor(content)
    expect(app.count(resume)).toBe(0)
    expect(reads()).toBe(2)
  })
}
