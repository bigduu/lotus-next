import { open, test, expect, type App, type OpenOptions } from "nsh/test"
const base = "http://127.0.0.1:19321/api/v1/",
  projects = base + "projects",
  item = projects + "/p1"
const initial = {
  id: "p1",
  name: "莲花",
  status: "active",
  revision: 3,
  project_path_status: "configured",
  project_path: "/repo",
  resource_revision: 1,
}
const sample = {
  id: "root-1",
  title: "原生交互",
  kind: "root",
  created_at: "2026-01-01T00:00:00.000Z",
  project_id: "p1",
  is_running: false,
  workspace_path: "/repo",
}
const sessions = base + "sessions?kind=root&project_id=p1&limit=60&offset=0"
const bootstrap = {
  schema_version: 1,
  server: { product: "bamboo" },
  api: { canonical_base_path: "/api/v1" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
}
const start = (extra: Exclude<OpenOptions["network"], string | null | undefined> = {}, width = 1180) =>
  open("./ProjectsFixture.tsx", {
    platform: "macos",
    width,
    height: 812,
    network: {
      [base + "bootstrap"]: { body: bootstrap },
      [projects]: { body: { projects: [initial] } },
      [item]: { body: initial },
      [item + "/session-categories"]: { body: { categories: [] } },
      [sessions]: { body: { sessions: [sample], total: 1 } },
      [base + "sessions/root-1"]: { body: { session: sample } },
      ...extra,
    },
  })
test("project draft uses the active primary root even with omitted workspace bindings", async () => {
  const app = await start()
  await app.waitFor("text:原生交互")
  await app.press("id:project-chat")
  await app.waitFor("text:chat p1 /repo")
  expect(app.requests().some((r) => r.method !== "GET")).toBe(false)
})

async function replaceLogin(app: App, modal = false) {
  if (modal) await app.keyboard.press("meta+i")
  else await app.press("id:replace-login")
  await app.waitFor("text:replaced")
}

test("project visit drops the old workspace and only reopens on a fresh admission", async () => {
  let next = false
  const app = await start({ [item]: () => ({ body: next ? { ...initial, project_path: "/fresh" } : initial }) })
  await app.waitFor("text:原生交互")
  next = true
  await replaceLogin(app)
  if (app.count("id:project-chat")) await app.press("id:project-chat")
  expect(app.count("text:chat p1 /repo")).toBe(0)
  expect(app.count("id:project-chat") + app.count("text:原生交互") + app.count("text:/repo")).toBe(0)
  expect(app.requests().filter(r => r.url === projects || r.url === item).length).toBe(2)
  await app.press("id:project-reconnect")
  await app.waitFor("text:原生交互")
  await app.press("id:project-chat")
  await app.waitFor("text:chat p1 /fresh")
  expect(app.requests().filter(r => r.url === item).length).toBe(2)
})

test("project visit stays closed on login rollback and allows leaving without reconnecting", async () => {
  const app = await start({}, 380)
  await app.waitFor("text:原生交互")
  await replaceLogin(app)
  await app.press("id:undo-login")
  await app.waitFor("text:restored")
  expect(app.count("id:project-chat") + app.count("id:project-picker")).toBe(0)
  expect(app.count("id:project-reconnect")).toBe(1)
  await app.press("id:projects-back")
  await app.waitFor("text:chat root-1")
  expect(app.requests().filter(r => r.url === projects).length).toBe(1)
})

test("project visit ignores a login at another origin", async () => {
  const app = await start({ ["http://127.0.0.1:19322/api/v1/bootstrap"]: { body: bootstrap } })
  await app.waitFor("text:原生交互")
  await app.press("id:other-login")
  await app.waitFor("text:other")
  expect(app.count("id:project-reconnect")).toBe(0)
  await app.press("id:project-chat")
  await app.waitFor("text:chat p1 /repo")
  expect(app.requests().filter(r => r.url === projects).length).toBe(1)
})

test("project visit closes a pending folder edit and clears its draft before a new admission", async () => {
  const app = await start()
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-folders")
  await app.press("id:project-bind")
  await app.waitFor("id:project-path")
  await app.type("id:project-path", "/private-draft")
  await replaceLogin(app, true)
  expect(app.count("id:project-path") + app.count("id:confirm")).toBe(0)
  await app.press("id:project-reconnect")
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-folders")
  await app.press("id:project-bind")
  await app.waitFor("id:project-path")
  expect(app.value("id:project-path")).toBe("")
  expect(app.requests().every(r => r.method === "GET")).toBe(true)
})

test("host identity must be admitted before project reads", async () => {
  const app = await start({
    [base + "bootstrap"]: { body: { ...bootstrap, auth: { ...bootstrap.auth, request_state: "unauthenticated" } } },
  })
  await app.waitFor("id:project-error")
  expect(app.requests().length).toBe(1)
  expect(app.count("id:project-add")).toBe(0)
})
test("session navigation checks the original project and exact creation time", async () => {
  const app = await start({ [base + "sessions/root-1"]: { body: { session: { ...sample, created_at: "new" } } } }, 510)
  await app.waitFor("text:原生交互")
  await app.press("id:project-session-root-1")
  await app.waitFor("id:project-error")
  expect(app.count("text:chat root-1")).toBe(0)
})
test("guarded dismissal returns from the host directory browser without binding the selected path", async () => {
  const app = await start({
    ["POST " + base + "workspace/browse-folder"]: { body: { current_path: "/other", folders: [] } },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-folders")
  await app.press("id:project-bind")
  await app.waitFor("id:project-path")
  await app.type("id:project-path", "/draft")
  for (const way of ["escape", "backdrop"]) {
    await app.press("id:browse-folder")
    await app.waitFor("text:使用此目录")
    if (way === "escape") await app.keyboard.press("escape")
    else await app.press("id:dismiss", { position: { x: 5, y: 6 } })
    await app.waitFor("id:project-path")
    expect(app.value("id:project-path")).toBe("/draft")
  }
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.count("id:modal"))
  await app.press("id:project-bind")
  await app.waitFor("id:project-path")
  expect(app.value("id:project-path")).toBe("")
  expect(app.requests().some((r) => r.url === item + "/workspaces")).toBe(false)
})

test("bind validates the selected host folder and uses a single CAS", async () => {
  const app = await start({
    ["POST " + base + "workspace/browse-folder"]: { body: { current_path: "/repo2", folders: [] } },
    ["POST " + base + "workspace/validate"]: { body: { path: "/repo2", is_valid: true } },
    ["POST " + item + "/workspaces"]: { status: 412 },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-folders")
  await app.press("id:project-bind")
  await app.press("id:browse-folder")
  await app.waitFor("text:使用此目录")
  await app.press("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:project-dialog-error")
  const writes = app.requests().filter((r) => r.url === item + "/workspaces")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({ path: "/repo2" })
  expect(Object.entries(writes[0].headers).some(([k, v]) => k.toLowerCase() === "if-match" && v === '"3"')).toBe(true)
})
test("project creation uses the validated folder, then selects the new project", async () => {
  const created = { ...initial, id: "p2", name: "Design", project_path: "/design" }
  let saved = false
  const app = await start(
    {
      [projects]: () => ({ body: { projects: saved ? [initial, created] : [initial] } }),
      ["POST " + base + "workspace/validate"]: { body: { is_valid: true, path: "/design" } },
      ["POST " + projects]: (r) => {
        expect(JSON.parse(r.body!)).toEqual({ name: "Design", project_path: "/design" })
        saved = true
        return { body: created }
      },
      [projects + "/p2"]: { body: created },
      [projects + "/p2/session-categories"]: { body: { categories: [] } },
      [sessions.replace("p1", "p2")]: { body: { sessions: [], total: 0 } },
    },
    480,
  )
  await app.waitFor("text:原生交互")
  await app.press("id:project-add")
  await app.type("id:project-name", "Design")
  await app.type("id:project-path", "/design")
  await app.press("id:confirm")
  await app.waitFor("text:暂无项目会话")
  await app.press("id:project-chat")
  await app.waitFor("text:chat p2 /design")
})
test("personal assistant opens without loading a local board", async () => {
  const app = await start()
  await app.waitFor("text:原生交互")
  await app.press("id:project-supervisor")
  await app.waitFor("id:supervisor-open")
  expect(app.requests().some(r => r.url.includes("/tickets/"))).toBe(false)
})
test("worktree draft uses an existing owned path; display-only labels are not executable", async () => {
  const tree = { path: "/repo/chat", branch: "chat", project_owned: true, openable: true, occupied: false }
  const app = await start({
    [item]: { body: { ...initial, new_chat_worktree: true } },
    [item + "/worktrees"]: {
      body: {
        project_id: "p1",
        repositories: [{ path: "/repo", worktrees: [tree, { ...tree, path: "/display", path_encoding: "escaped" }] }],
      },
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-chat")
  await app.waitFor("id:tree-chat-/repo/chat")
  expect(app.count("id:tree-chat-/display")).toBe(0)
  await app.press("id:tree-chat-/repo/chat")
  await app.waitFor("text:chat p1 /repo/chat")
})
const gitRoutes = {
  [item + "/worktrees"]: {
    body: { project_id: "p1", default_root: null, repositories: [{ path: "/repo", worktrees: [] }] },
  },
  ["POST " + base + "worktrees/validate-root"]: { body: { path: "/private/tmp/trees" } },
}
test("worktree creation uses the reviewed host path and disables replay if Git may have succeeded", async () => {
  const app = await start({ ...gitRoutes, ["POST " + item + "/worktrees"]: { status: 500 } })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-trees")
  await app.waitFor("id:tree-create")
  await app.press("id:tree-create")
  await app.type("id:project-name", "native")
  await app.type("id:tree-branch", "feature/native")
  await app.type("id:project-path", "/tmp/trees")
  await app.press("id:confirm")
  await app.waitFor("text:根目录 · /private/tmp/trees")
  expect(app.requests().filter((r) => r.url === item + "/worktrees" && r.method === "POST").length).toBe(0)
  await app.press("id:confirm")
  await app.waitFor("text:未确认工作树创建结果，请关闭窗口并刷新工作树列表，检查目录和分支。")
  expect(app.enabled("id:confirm")).toBe(false)
  const writes = app.requests().filter((r) => r.url === item + "/worktrees" && r.method === "POST")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({
    repository: "/repo",
    root: "/private/tmp/trees",
    name: "native",
    branch: "feature/native",
  })
})
test("project worktree preferences confirm the normalized host path and do not overwrite the global default", async () => {
  const path = base + "worktrees/preferences"
  const app = await start({
    ...gitRoutes,
    [path]: { body: { default_root: "/global" } },
    ["PUT " + path]: { body: { default_root: "/global", project_roots: { p1: "/private/tmp/trees" } } },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-trees")
  await app.waitFor("id:tree-settings")
  await app.press("id:tree-settings")
  await app.waitFor("id:tree-root")
  await app.type("id:tree-root", "/tmp/trees")
  await app.press("id:confirm")
  await app.waitFor("text:新目录 · /private/tmp/trees")
  await app.press("id:confirm")
  await app.waitFor("text:工作树设置已保存")
  const writes = app.requests().filter((r) => r.method === "PUT")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({ project_id: "p1", root: "/private/tmp/trees" })
})
test("stale project root preferences do not overwrite another editor", async () => {
  let reads = 0
  const app = await start({
    ...gitRoutes,
    [base + "worktrees/preferences"]: () => ({ body: reads++ === 0 ? {} : { project_roots: { p1: "/other" } } }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-trees")
  await app.waitFor("id:tree-settings")
  await app.press("id:tree-settings")
  await app.waitFor("id:tree-root")
  await app.type("id:tree-root", "/tmp/trees")
  await app.press("id:confirm")
  await app.waitFor("text:新目录 · /private/tmp/trees")
  await app.press("id:confirm")
  await app.waitFor("id:tree-settings-error")
  expect(app.requests().some((r) => r.method === "PUT")).toBe(false)
})
test("new chat worktree preference saves only the project flag", async () => {
  const app = await start({
    [item]: { body: { ...initial, new_chat_worktree: false } },
    ["PATCH " + item]: { body: { ...initial, new_chat_worktree: true, revision: 4 } },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-edit")
  await app.press("id:project-chat-default")
  await app.press("role:option[独立 Git 工作树]")
  await app.press("id:confirm")
  await app.waitFor("text:项目已更新")
  const writes = app.requests().filter((r) => r.method === "PATCH")
  expect(writes.length).toBe(1)
  expect(JSON.parse(writes[0].body!)).toEqual({ new_chat_worktree: true })
})
test("default Git chat opens only after explicit creation and verified CAS binding", async () => {
  let created = "",
    branch = ""
  const project = { ...initial, new_chat_worktree: true }
  const app = await start({
    ...gitRoutes,
    [item]: { body: project },
    [item + "/worktrees"]: () => ({
      body: {
        project_id: "p1",
        default_root: "/tmp/trees",
        repositories: [
          {
            path: "/repo",
            worktrees: created
              ? [{ path: created, branch, openable: true, occupied: false, project_owned: false }]
              : [],
          },
        ],
      },
    }),
    ["POST " + item + "/worktrees"]: (r) => {
      const body = JSON.parse(r.body!)
      created = body.root + "/" + body.name
      branch = body.branch
      return { body: { path: created } }
    },
    ["POST " + base + "workspace/validate"]: () => ({ body: { path: created, is_valid: true } }),
    ["POST " + item + "/workspaces"]: () => ({
      body: { ...project, workspace_bindings: [{ path: created }], revision: 4 },
    }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-chat")
  await app.waitFor("id:tree-branch")
  await app.press("id:confirm")
  await app.waitFor("text:创建工作树并新建会话")
  expect(created).toBe("")
  await app.press("id:confirm")
  await app.waitUntil(() => !!created)
  await app.waitFor("text:chat p1 " + created)
  expect(branch.startsWith("chat/chat-")).toBe(true)
  expect(app.requests().filter((r) => r.url === item + "/workspaces").length).toBe(1)
  expect(app.requests().filter((r) => r.method === "POST" && r.url === item + "/worktrees").length).toBe(1)
})
const managerUrl = base + "supervisor/default/"
const supervisor = { session_id: "bamboo-default-supervisor", incarnation_id: "f0315250-349e-4240-ad0f-d58b94268a11" }
function access(revision = 2, allowed = ["p1"], live = true) {
  const scope = { supervisor, state_revision: revision, allowed_projects: allowed }
  const owner_authorization = {
    available: true,
    required: true,
    kind: "existing_access",
    http_registration: false,
    code: null,
  }
  const projectScope = {
    scope,
    owner_authorization,
    code: allowed.length ? "project_scope_configured" : "project_scope_uninitialized",
    capabilities: { project_scope_v1: true, supervised_root_create_v1: true, project_scope_http_write_v1: true },
  }
  const directory = {
    scope,
    owner_authorization,
    capabilities: { managed_sessions_http_v1: true },
    sessions: live
      ? [
          {
            session_id: sample.id,
            link_revision: revision,
            enabled: true,
            authorized: true,
            target_created_at: sample.created_at,
            target_metadata_version: 1,
            target_project_id: "p1",
          },
        ]
      : [],
  }
  return { directory, projectScope }
}
for (const stage of ["confirmation", "session proof"]) {
  test("project visit cancels the Supervisor directory change during " + stage, async () => {
    const data = access(2, ["p1"], false)
    const proof = base + "sessions/root-1"
    const app = await start({
      [managerUrl + "scope"]: { body: data.projectScope },
      [managerUrl + "sessions"]: { body: data.directory },
      [proof]: { body: { session: sample }, delay: stage === "session proof" ? 1500 : 0 },
      ["PUT " + managerUrl + "sessions/root-1"]: { status: 409 },
    })
    await app.waitFor("text:原生交互")
    await app.press("id:project-supervisor")
    await app.waitUntil(() => app.enabled("id:scope-load"))
    await app.press("id:scope-load")
    await app.waitFor("id:scope-attach-root-1")
    await app.press("id:scope-attach-root-1")
    await app.waitFor("id:confirm")
    if (stage === "session proof") {
      await app.press("id:confirm")
      await app.waitUntil(() => app.requests().some(r => r.url === proof))
    }
    await replaceLogin(app, stage === "confirmation")
    if (app.count("id:confirm")) {
      await app.press("id:confirm")
      await app.waitUntil(() => app.requests().some(r => r.method === "PUT") || !app.count("id:scope-load"))
    }
    if (stage === "session proof") await app.wait(1700)
    expect(app.requests().filter(r => r.method === "PUT").length).toBe(0)
    expect(app.count("id:scope-load") + app.count("id:confirm") + app.count("id:scope-attach-root-1")).toBe(0)
    await app.press("id:project-reconnect")
    await app.waitFor("text:原生交互")
    expect(app.count("id:scope-load") + app.count("id:confirm")).toBe(0)
  })
}

test("Supervisor link changes need review, a scoped receipt and an authorized readback", async () => {
  let enabled = false,
    revision = 2
  const data = () => access(revision, ["p1"], enabled)
  const app = await start({
    [managerUrl + "scope"]: () => ({ body: data().projectScope }),
    [managerUrl + "sessions"]: () => ({ body: data().directory }),
    ["PUT " + managerUrl + "sessions/root-1"]: (r) => {
      const request = JSON.parse(r.body!)
      expect(request).toEqual({
        incarnation_id: supervisor.incarnation_id,
        expected_state_revision: revision,
        enabled: !enabled,
      })
      enabled = request.enabled
      revision++
      return {
        body: {
          receipt: { supervisor, state_revision: revision, link_revision: enabled ? revision : null, changed: true },
        },
      }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-supervisor")
  await app.waitUntil(() => app.enabled("id:scope-load"))
  await app.press("id:scope-load")
  await app.waitFor("id:scope-attach-root-1")
  await app.press("id:scope-attach-root-1")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(0)
  await app.press("id:confirm")
  await app.waitFor("id:scope-detach-root-1")
  await app.press("id:scope-detach-root-1")
  await app.press("id:confirm")
  await app.waitFor("id:scope-attach-root-1")
  expect(revision).toBe(4)
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(2)
})
test("Supervisor project edits reject changed scope before writing", async () => {
  let revision = 2
  const app = await start({
    [managerUrl + "scope"]: () => ({ body: access(revision).projectScope }),
    [managerUrl + "sessions"]: () => ({ body: access(revision).directory }),
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-supervisor")
  await app.waitUntil(() => app.enabled("id:scope-load"))
  await app.press("id:scope-load")
  await app.waitFor("id:scope-project-p1")
  await app.press("id:scope-project-p1")
  revision = 3
  await app.press("id:confirm")
  await app.waitFor("text:尚未核实更改，请刷新并核对管理范围。")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(0)
})
test("current-user Supervisor access has no attach controls and only reads identity-bound history", async () => {
  const { projectScope, directory } = access()
  const target = {
    session_id: sample.id,
    created_at: "2026-11-15T00:00:00.000Z",
    kind: "root",
    root_session_id: sample.id,
    parent_session_id: null,
    authority_sha256: "a".repeat(64),
    ancestry_sha256: "b".repeat(64),
    metadata_version: 1,
    project_id: "p1",
  }
  const managed = { kind: "current_user", requires_session_attachment: false }
  const app = await start({
    [managerUrl + "scope"]: {
      body: {
        ...projectScope,
        code: "current_user_scope_ready",
        capabilities: { ...projectScope.capabilities, supervisor_current_user_scope_v1: true },
        management_access: {
          ...managed,
          default_all_projects: true,
          default_all_sessions: true,
          requires_project_authorization: false,
          orchestration_revision: 2,
        },
      },
    },
    [managerUrl + "sessions"]: {
      body: {
        ...directory,
        legacy_links: {},
        next_after: "root-2",
        management_access: managed,
        capabilities: {
          ...directory.capabilities,
          supervisor_current_user_scope_v1: true,
          current_user_bound_history_v1: true,
        },
        sessions: [
          {
            ...directory.sessions[0],
            target_created_at: target.created_at,
            kind: "root",
            root_session_id: sample.id,
            parent_session_id: null,
            link_revision: 0,
            authorization_error: null,
            current_user_target: target,
          },
        ],
      },
    },
    ["POST " + managerUrl + "sessions/root-1/history"]: (r) => {
      expect(JSON.parse(r.body!)).toEqual({ supervisor, target })
      return {
        body: {
          session_id: sample.id,
          history_snapshot_source: "durable",
          supervisor,
          current_user_target: target,
          messages: [{ role: "user", content: "绑定记录" }],
        },
      }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-supervisor")
  await app.waitUntil(() => app.enabled("id:scope-load"))
  await app.press("id:scope-load")
  await app.waitFor("id:scope-view-root-1")
  expect(app.shows("text:已知会话")).toBe(false)
  expect(app.shows("text:root-1")).toBe(true)
  expect(app.enabled("id:scope-more")).toBe(true)
  await app.type("id:scope-query", "新查询")
  expect(app.enabled("id:scope-more")).toBe(false)
  expect(app.shows("id:scope-detach-root-1")).toBe(false)
  expect(app.shows("id:scope-project-p1")).toBe(false)
  await app.press("id:scope-view-root-1")
  await app.waitFor("text:你 · 绑定记录")
  expect(app.requests().filter((r) => r.method === "PUT").length).toBe(0)
})

test("a group can exist before a chat, and removing a different group preserves its chats", async () => {
  const first = { id: "section:old", name: "旧组" }
  const sidebar = { sections: [first], session_sections: { "root-1": first.id as string | null }, hidden_legacy: false }
  let saved = { ...initial, sidebar }
  const app = await start({
    [item]: () => ({ body: saved }),
    ["PATCH " + item]: (r) => {
      const body = JSON.parse(r.body!)
      expect(Object.keys(body)).toEqual(["sidebar"])
      saved = { ...saved, ...body, revision: saved.revision + 1 }
      return { body: saved }
    },
  })
  await app.waitFor("text:原生交互")
  await app.press("id:project-tab-sections")
  await app.type("id:section-name", "新组")
  await app.press("id:section-create")
  await app.waitFor("text:新组")
  expect(saved.sidebar.session_sections["root-1"]).toBe(first.id)
  await app.press("id:section-remove-section:old")
  await app.press("id:confirm")
  await app.waitUntil(() => app.count("id:section-remove-section:old") === 0)
  expect(saved.sidebar.session_sections["root-1"]).toBe(null)
  expect(saved.sidebar.sections.map((s) => s.name)).toEqual(["新组"])
  expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(2)
})
