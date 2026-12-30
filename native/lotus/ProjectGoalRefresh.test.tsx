import { expect, test, type App } from "nsh/test"
import { api, endpoint, goal, goalSession, manager, now, preview, project, snapshot, write } from "./ProjectGoalFixture"
import { supervisorId } from "./ProjectService"

const plan = snapshot({
  ...goal(), ticket_ids: [], mode: "manage", expires_at: "2100-01-01T00:00:00Z", reason: "owner",
  proposed_plan: [{ title: "验收安装包", objective: "运行安装", acceptance: "成功启动", depends_on: [] }],
})
const inbox = api + "personal/project-reports"
const uncertain = "text:无法确认是否已保存。请先刷新核对，避免重复操作。没有自动重新提交。"
const input = "id:goal-input"

async function press(app: App, id: string) {
  await app.waitFor("id:" + id)
  await app.waitUntil(() => app.enabled("id:" + id))
  await app.press("id:" + id)
}
async function openEditor(app: App, personal: boolean, deciding: boolean) {
  if (personal) {
    await press(app, "open-project-reports")
    await press(app, "report-open-first")
  } else await press(app, "open-project-goals")
  await app.waitFor(deciding ? "id:goal-objective" : input)
}

for (const personal of [false, true]) {
  const session = personal ? supervisorId : manager
  const finish = personal ? "mod+i" : "mod+j"
  for (const action of ["edit", "approve", "sending"] as const) {
    for (const event of action === "sending" ? ["interrupted"] : ["menu", "interrupted"]) {
      test("goal survives same-session refresh · " + [session, action, event].join(" "), async () => {
        const deciding = action !== "edit"
        const url = api + "sessions/" + session
        let offline = false, reads = 0, writes = 0
        let release!: () => void
        const receipt = new Promise<void>(resolve => { release = resolve })
        const app = await preview({
          [url]: () => {
            reads++
            return offline ? { status: 503 } : { headers: { etag: '"3"' }, body: { session: goalSession(session) } }
          },
          [endpoint]: { body: deciding ? plan : snapshot() },
          [inbox + "/status"]: { body: { unread: 1 } },
          [inbox]: { body: { revision: "inbox", reports: [{
            id: "first", kind: "progress", project_id: "alpha", goal_id: "objective",
            created_at: now, text: "项目进展", read: false,
          }] } },
          [write]: async () => {
            writes++
            if (action === "sending") await receipt
            return { status: 503 }
          },
        }, 1180, session, "zh-CN", "./ProjectGoalRefreshFixture.tsx")
        try {
          await openEditor(app, personal, deciding)
          if (deciding) {
            await press(app, "plan-approve")
            await press(app, "plan-confirm")
            await app.waitUntil(() => writes === 1)
            if (action === "approve") await app.waitFor(uncertain)
          } else {
            await app.type(input, "原目标")
            await app.type("id:goal-acceptance", "原验收")
            await press(app, "goal-manage")
          }
          if (event === "menu") {
            await press(app, "goal-close")
            await app.waitUntil(() => !app.count("id:goal-dialog"))
            const before = reads
            await press(app, "more-chat")
            await press(app, "chat-menu-reload")
            await app.waitUntil(() => reads > before)
          } else {
            const before = reads
            offline = true
            await app.keyboard.press(finish)
            await app.waitUntil(() => reads > before && !app.count("id:goal-dialog"))
            expect(app.count(input) + app.count("id:plan-confirm")).toBe(0)
            release()
            offline = false
            await app.keyboard.press(finish)
          }
          await openEditor(app, personal, deciding)
          if (deciding) {
            expect(app.count("id:plan-approve") + app.count("id:plan-reject") + app.count("id:plan-confirm")).toBe(0)
            expect(app.shows(uncertain)).toBe(true)
          } else {
            expect(app.value(input)).toBe("原目标")
            expect(app.value("id:goal-acceptance")).toBe("原验收")
            expect(app.shows("text:仅跟进进度")).toBe(true)
          }
          expect(writes).toBe(deciding ? 1 : 0)
        } finally { release() }
      })
    }
  }
}

for (const change of ["revoked", "removed", "recreated", "new token"]) {
  test("a different or retired actor cannot restore a goal · " + change, async () => {
    let phase = 0, reads = 0
    const app = await preview({
      [api + "sessions/" + manager]: () => {
        reads++
        if (phase === 1) return { status: change === "revoked" ? 403 : change === "removed" ? 404 : 503 }
        const session = goalSession(manager)
        if (phase === 2 && change === "recreated") session.created_at = "2026-12-29T00:00:00Z"
        if (phase === 2 && change === "new token") session.root_mode_birth_token = "ff".repeat(32)
        return { headers: { etag: '"3"' }, body: { session } }
      },
      [endpoint]: { body: snapshot() },
    }, 1180, manager, "zh-CN", "./ProjectGoalRefreshFixture.tsx")
    await openEditor(app, false, false)
    await app.type(input, "只在原会话保留")
    const before = reads
    phase = 1
    await app.keyboard.press("mod+j")
    await app.waitUntil(() => reads > before && !app.count("id:goal-dialog"))
    phase = 2
    await app.keyboard.press("mod+j")
    await openEditor(app, false, false)
    expect(app.value(input)).toBe("")
    expect(app.requests().some(r => r.method === "POST")).toBe(false)
  })
}

for (const change of ["moved", "archived"]) {
  test("a changed project leaves the sibling report draft alone · " + change, async () => {
    const beta = { ...project, id: "beta", name: "乙项目", project_path: "/beta" }
    let editing = false
    const alpha = () => !editing ? project : change === "moved"
      ? { ...project, project_path: "/new" } : { ...project, status: "archived" }
    const report = { id: "first", kind: "progress", project_id: "alpha", goal_id: "objective", created_at: now, text: "进展", read: false }
    const app = await preview({
      [api + "projects"]: () => ({ body: { projects: [alpha(), beta] } }),
      [api + "projects/alpha"]: () => ({ body: alpha() }),
      [api + "projects/beta"]: { body: beta },
      [api + "projects/beta/goals"]: { body: { ...snapshot(), project_id: "beta" } },
      [endpoint]: { body: snapshot() },
      [inbox + "/status"]: { body: { unread: 2 } },
      [inbox]: { body: { revision: "two", reports: [report, { ...report, id: "second", project_id: "beta" }] } },
    }, 1180, supervisorId)
    await press(app, "open-project-reports")
    await press(app, "report-open-second")
    await app.waitFor(input)
    await app.type(input, "乙项目目标")
    await press(app, "goal-back")
    await press(app, "report-open-first")
    await app.waitFor(input)
    expect(app.value(input)).toBe("")
    await app.type(input, "甲项目目标")
    editing = true
    await press(app, "goal-reload")
    await app.waitFor("id:goal-notice")
    await press(app, "goal-close")
    await app.waitUntil(() => !app.count("id:goal-dialog"))
    await press(app, "inspector")
    await app.waitUntil(() => !app.shows("id:open-project-reports"))
    await press(app, "inspector")
    await press(app, "open-project-reports")
    await press(app, "report-open-second")
    await app.waitFor(input)
    expect(app.value(input)).toBe("乙项目目标")
    expect(app.requests().some(r => r.method === "POST")).toBe(false)
  })
}
