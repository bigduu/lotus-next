import { expect, test, type App } from "nsh/test"
import { api, composerApp, knownImageRoute, root, supervisor, supervisorRoutes } from "./composerHarness"
import { scope } from "./ProjectParityNetwork"

const history = api + "history/" + supervisor, previous = history + "?limit=100&before_message_id=1.witness"
const middle = history + "?limit=100&before_message_id=101.witness"
const input = "id:message-input", send = "id:send", saved = "id:supervisor-saved", compact = "id:supervisor-photo-summary"
const ready = (app: App, id: string) => app.waitUntil(() => app.shows(id) && app.enabled(id))
const content = ["Early work", "Next work", "Later draft"]
const order = (app: App) => app.texts().filter(t => content.includes(t) || t === "Answer" || t === "Recent")

async function submit(app: App, index: number, photos = 0) {
  await ready(app, input)
  if (photos) {
    await app.paste(input, { files: Array.from({ length: photos }, () => "./fixtures/icon.png") })
    await app.waitFor("id:photo-" + (photos - 1))
  }
  await app.type(input, content[index])
  await ready(app, send)
  await app.press(send)
}

for (const mode of ["primary", "split", "history first", "unconfirmed next", "newer page"]) {
  test("a later Supervisor history page stays after the earlier receipt · " + mode, async () => {
    const split = mode === "split" || mode === "history first"
    const held = mode === "history first"
    const ids: string[] = []
    let published = false, advanced = false
    const user = (i: number) => ({ id: ids[i], role: "user", content: content[i], created_at: root.created_at })
    const after = Array.from({ length: 99 }, (_, i) => ({
      id: "result-" + i, role: "assistant", content: "Answer", hidden_from_ui: i < 98, created_at: root.created_at,
    }))
    const recent = Array.from({ length: 100 }, (_, i) => ({
      id: "recent-" + i, role: "assistant", content: "Recent", hidden_from_ui: i < 99, created_at: root.created_at,
    }))
    const page = (start: number, messages: object[]) => ({ body: {
      session_id: supervisor, is_delta: false, history_start_index: start,
      total_message_count: advanced ? 201 : published ? 101 : 0,
      next_before_message_id: start ? start + ".witness" : null, messages,
    } })
    const app = await composerApp(supervisor, {
      ...supervisorRoutes(true, scope), ...knownImageRoute,
      ["POST " + api + "chat"]: req => {
        const id = JSON.parse(req.body!).message_id
        ids.push(id)
        if (ids.length === 3) return { status: 503, headers: { "x-hold": "1" } }
        return { headers: held && ids.length === 2 ? { "x-hold": "1" } : undefined,
          body: { session_id: supervisor, message_id: id, ingress_seq: ids.length, status: "accepted" } }
      },
      [history]: () => advanced ? page(101, recent) : published ? page(1, [user(1), ...after]) : page(0, []),
      [middle]: () => page(1, [user(1), ...after]),
      [previous]: () => page(0, [user(0)]),
    }, { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) }, "./SupervisorSendFixture.tsx")
    await app.waitFor("text:Supervisor")
    if (split) {
      await app.press("id:cite")
      await app.waitFor("id:ticket-reference")
    }
    await submit(app, 0, split ? 6 : 0)
    await app.waitFor(saved)
    await submit(app, 1, split ? 4 : 0)
    if (held) await app.waitFor("text:held")
    else await app.waitUntil(() => app.count(saved) === 2)
    if (split) {
      await app.press("id:peer")
      await app.waitFor("text:split pane")
      await ready(app, input)
      await app.type(input, "A separate edit")
      await app.press("id:peer")
      await app.waitFor("text:main pane")
    }
    expect(order(app)).toEqual(content.slice(0, 2))
    published = true
    await app.press("id:refresh")
    await app.waitFor("id:user-" + ids[1])
    await app.waitFor("id:load-earlier")
    expect(order(app)).toEqual([content[0], content[1], "Answer"])
    if (held) {
      await app.press("id:release")
      await app.waitFor("text:released")
      await app.waitFor(compact)
      expect(order(app)).toEqual([content[0], content[1], "Answer"])
    }
    if (split) {
      expect(app.count(compact)).toBe(1)
      expect(app.shows("text:Selected work")).toBe(true)
      await app.press("id:peer")
      await app.waitFor("text:split pane")
      await ready(app, input)
      expect(app.value(input)).toBe("A separate edit")
      // The POST receipt refreshes both panes. A manual refresh is local.
      if (held) await app.waitFor("id:user-" + ids[1])
      expect(order(app)).toEqual(held ? [content[0], content[1], "Answer"] : content.slice(0, 2))
      expect(app.count(compact)).toBe(1)
      await app.press("id:peer")
      await app.waitFor("text:main pane")
    }
    const pending = mode === "unconfirmed next"
    if (mode === "newer page") {
      advanced = true
      await app.press("id:refresh")
      await app.waitFor("text:Recent")
      expect(order(app)).toEqual([content[0], "Recent"])
      await ready(app, "id:load-earlier")
      await app.press("id:load-earlier")
      await app.waitFor("id:user-" + ids[1])
      expect(order(app)).toEqual([content[0], content[1], "Answer", "Recent"])
      expect(app.requests().filter(req => req.url === middle).length).toBe(1)
    }
    if (pending) {
      await submit(app, 2)
      await app.waitFor("text:held")
      await app.type(input, "Keep my draft")
      await app.press("id:release")
      await ready(app, "id:supervisor-retry")
      expect(order(app)).toEqual([content[0], content[1], "Answer", content[2]])
    }
    await ready(app, "id:load-earlier")
    await app.press("id:load-earlier")
    await app.waitFor("id:user-" + ids[0])
    await app.waitUntil(() => !app.shows("id:load-earlier"))
    expect(order(app)).toEqual([content[0], content[1], "Answer", ...(pending ? [content[2]] : []), ...(advanced ? ["Recent"] : [])])
    expect(app.shows(compact) || app.shows(saved)).toBe(false)
    expect(app.requests().filter(req => req.url === previous).length).toBe(1)
    expect(ids.length).toBe(pending ? 3 : 2)
    if (pending) {
      expect(app.value(input)).toBe("Keep my draft")
      expect(app.shows("id:supervisor-retry")).toBe(true)
    }
  }, 30000)
}
