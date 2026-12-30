import { expect, open, test, type App } from "nsh/test"
import { chooseSkillFile, reason, tooLarge } from "./SkillImportService"
import { MAX_SKILL_BYTES } from "../../src/services/skill/skillDocument"
import { api, bootstrap, inventory, managed, network, openSkills, origin, section, typed, writeRequests, type Routes } from "./skillHarness"
import type { SkillDefinition } from "./SkillCatalog"

const preview = api + "skills/import/preview", install = api + "skills/import"
const servers = api + "mcp/servers", toolList = servers + "/mail/tools"
const content = "---\nname: Réview Notes\ndescription: Write a summary.\n---\nCheck carefully."
const draft = { id: "review-notes", markdown: content }
const skill: SkillDefinition = {
  id: draft.id, name: "Réview Notes", description: "Write a summary.", prompt: "Check carefully.", tool_refs: [],
}
const linked: SkillDefinition = {
  id: "app-mail", name: "app-mail", description: "Read mail", prompt: "Read carefully.",
  metadata: { lotus_mcp_server: "mail" }, tool_refs: ["mcp__mail__read"],
}
const encode = (value: string) => new TextEncoder().encode(value)
const file = { name: "SKILL.md", data: encode(content) }
const server = (status = "Degraded", command = "private-command") => ({
  id: "mail", name: "Mail", enabled: true, runtime: { status },
  config: { transport: { type: "stdio", command, args: ["private-argument"] } },
})
const appList = () => ({ body: { servers: [
  { ...server("ready"), id: "../other" }, { ...server("ready"), enabled: false, id: "off" },
  { ...server("stopped"), id: "down" }, server(),
] } })
const tools = (name = "list.files") => ({ body: { tools: [
  { alias: "mcp__mail__read", server_id: "other", original_name: "wrong-server" },
  { alias: "mcp__mail__read", server_id: "mail", original_name: name, description: "private-description" },
  { alias: "mcp__mail__other", server_id: "mail", original_name: "other" },
  { alias: "Bash", server_id: "mail", original_name: "not-an-alias" },
] } })

function routes(item = skill, source = "user"): Routes {
  let installed = false, enabled = false
  return {
    [servers]: appList(), [toolList]: tools(),
    ["POST " + preview]: { body: { skill: item } },
    ["POST " + install]: (request) => {
      installed = true
      enabled = JSON.parse(request.body!).enabled
      return { body: { skill: item } }
    },
    [section]: () => typed(installed && !enabled ? [item.id] : []),
    [managed]: () => ({ body: !installed ? inventory : {
      skills: [...inventory.skills, item], management: { entries: [...inventory.management.entries,
        { id: item.id, name: item.name, description: item.description, availability: "ready", source },
      ] },
    } }),
  }
}
async function enter(app: App) {
  await app.waitUntil(() => app.enabled("id:skill-import"))
  await app.press("id:skill-import")
  await app.waitFor("id:skill-from-file")
}
async function fileEditor(extra: Routes = {}, width = 1200, locale = "en-US") {
  const app = await openSkills({ ...routes(), ...extra }, width, locale)
  await enter(app)
  await app.press("id:skill-from-file")
  await app.waitFor("id:skill-markdown")
  return app
}
async function choose(app: App) {
  app.onPick(() => [file])
  await app.press("id:skill-choose")
  await app.waitUntil(() => app.enabled("id:skill-preview"))
}
async function inspect(app: App) {
  await app.press("id:skill-preview")
  await app.waitFor("id:skill-install")
  await app.waitUntil(() => app.enabled("id:skill-install"))
}
async function linkedEditor(extra: Routes = {}) {
  const app = await openSkills({ ...routes(linked), ...extra }, 392)
  await enter(app)
  await app.press("id:skill-from-app")
  await app.waitFor("id:skill-tool-0")
  expect(app.shows("id:skill-tool-2")).toBe(false)
  expect(app.enabled("id:skill-app-next")).toBe(false)
  await app.press("id:skill-tool-0")
  await app.press("id:skill-app-next")
  await app.waitFor("id:skill-markdown")
  return app
}

test("the local file stays editable until preview and install is separately confirmed, disabled by default", async () => {
  const app = await fileEditor()
  await choose(app)
  expect(app.value("id:skill-markdown")).toBe(content)
  expect(app.value("id:skill-id")).toBe(draft.id)
  expect(writeRequests(app)).toEqual([])
  await inspect(app)
  await app.waitFor("text:" + skill.prompt)
  expect(writeRequests(app).map((request) => request.url)).toEqual([preview])
  expect(JSON.parse(writeRequests(app)[0].body!)).toEqual(draft)
  await app.press("id:skill-install")
  await app.waitFor("id:skill-added")
  expect(app.shows("id:skill-apply")).toBe(false)
  expect(app.shows("id:skill-import-dialog")).toBe(false)
  expect(writeRequests(app).map((request) => request.url)).toEqual([preview, install])
  expect(JSON.parse(writeRequests(app)[1].body!)).toEqual({ ...draft, enabled: false })
  expect(app.requests().filter((request) => request.url === managed).length).toBe(2)
})

test("only chosen matching aliases are declared and the enable choice is read back", async () => {
  const app = await linkedEditor()
  const markdown = app.value("id:skill-markdown")!
  expect(markdown.includes('allowed-tools: ["mcp__mail__read"]')).toBe(true)
  expect(markdown.includes('lotus_mcp_server: "mail"')).toBe(true)
  expect(markdown.includes("list.files")).toBe(true)
  expect(/private-|wrong-server|not-an-alias|mcp__mail__other/.test(markdown)).toBe(false)
  expect(writeRequests(app)).toEqual([])
  await inspect(app)
  await app.press("id:skill-enable")
  await app.press("id:skill-install")
  await app.waitFor("id:skill-added")
  await app.waitFor("id:skill-apply")
  expect(JSON.parse(writeRequests(app)[1].body!)).toEqual({ id: linked.id, markdown, enabled: true })
  expect(app.requests().filter((r) => r.url === toolList).length >= 3).toBe(true)
})

test("cancel and invalid files leave the existing edit alone without sending it", async () => {
  const app = await fileEditor()
  await app.type("id:skill-markdown", "Keep this edit")
  app.onPick(() => null)
  await app.press("id:skill-choose")
  await app.waitUntil(() => app.enabled("id:skill-choose"))
  expect(app.shows("id:skill-import-error")).toBe(false)
  for (const item of [
    { name: "bad.md", data: new Uint8Array([0x80]) },
    { name: "large.md", data: new Uint8Array(MAX_SKILL_BYTES + 1) },
    { name: "blank.md", data: encode("  ") },
  ]) {
    app.onPick(() => [item])
    await app.press("id:skill-choose")
    await app.waitFor("id:skill-import-error")
    await app.waitUntil(() => app.enabled("id:skill-choose"))
    expect(app.value("id:skill-markdown")).toBe("Keep this edit")
    expect(app.enabled("id:skill-preview")).toBe(false)
  }
  await app.press("id:skill-import-cancel")
  await app.waitUntil(() => !app.shows("id:skill-import-dialog"))
  expect(writeRequests(app)).toEqual([])
})

test("the picker rejects multiple results, path labels, inconsistent byte counts and oversized Unicode input", async () => {
  const item = { name: file.name, status: "read" as const, size: file.data.length,
    type: "text/markdown", file: new File([file.data], file.name) }
  for (const result of [[item, item], [{ ...item, size: 0 }], [{ ...item, name: "../SKILL.md" }]]) {
    const value = await chooseSkillFile(() => true, async () => result).catch(e => reason(e, "skill_import_invalid"))
    expect(value).toBe("skill_import_read_error")
  }
  expect(tooLarge("a".repeat(MAX_SKILL_BYTES))).toBe(false)
  expect(tooLarge("文".repeat(175000))).toBe(true)
})

test("pasted drafts and generated app drafts remain separate and going back revokes the old preview", async () => {
  const app = await fileEditor()
  await app.type("id:skill-markdown", content)
  await app.waitUntil(() => app.enabled("id:skill-preview"))
  await app.clear("id:skill-id")
  await app.type("id:skill-id", "../wrong")
  expect(app.enabled("id:skill-preview")).toBe(false)
  await app.clear("id:skill-id")
  await app.type("id:skill-id", draft.id)
  await app.press("id:skill-import-back")
  await app.press("id:skill-from-app")
  await app.waitFor("id:skill-tool-0")
  await app.press("id:skill-tool-0")
  await app.press("id:skill-app-next")
  await app.waitFor("id:skill-markdown")
  expect(app.value("id:skill-markdown")!.includes("Check carefully")).toBe(false)
  await app.press("id:skill-import-back")
  await app.press("id:skill-import-back")
  await app.press("id:skill-from-file")
  await app.waitFor("id:skill-markdown")
  expect(app.value("id:skill-markdown")).toBe(content)
  expect(app.value("id:skill-id")).toBe(draft.id)
  await inspect(app)
  await app.press("id:skill-enable")
  await app.press("id:skill-import-back")
  await app.waitFor("id:skill-preview")
  expect(app.shows("id:skill-install")).toBe(false)
  await inspect(app)
  await app.press("id:skill-install")
  await app.waitFor("id:skill-added")
  expect(writeRequests(app).map(item => item.url)).toEqual([preview, preview, install])
  expect(JSON.parse(writeRequests(app)[2].body!).enabled).toBe(false)
})

for (const action of ["back", "via file", "reselect", "other tool", "new target", "renamed tool"]) {
  test("connected edits belong to one app target and exact tool set · " + action, async () => {
    let changed = false
    const app = await linkedEditor({
      [servers]: () => ({ body: { servers: [server("ready", changed && action === "new target" ? "other" : "same")] } }),
      [toolList]: () => tools(changed && action === "renamed tool" ? "new.name" : "list.files"),
    })
    const markdown = app.value("id:skill-markdown") + "\nPlease sort each note by subject."
    await app.clear("id:skill-markdown")
    await app.type("id:skill-markdown", markdown)
    await app.clear("id:skill-id")
    await app.type("id:skill-id", "daily-inbox")
    await app.press("id:skill-import-back")
    await app.waitFor("id:skill-app-next")
    if (action === "reselect") {
      await app.press("id:skill-tool-0")
      expect(app.enabled("id:skill-app-next")).toBe(false)
    } else {
      await app.press("id:skill-import-back")
      if (action === "via file") {
        await app.press("id:skill-from-file")
        expect(app.value("id:skill-markdown")).toBe("")
        await app.type("id:skill-markdown", content)
        await app.press("id:skill-import-back")
      }
      changed = true
      await app.press("id:skill-from-app")
      await app.waitFor("id:skill-tool-0")
      expect(app.enabled("id:skill-app-next")).toBe(false)
    }
    await app.press(action === "other tool" ? "id:skill-tool-1" : "id:skill-tool-0")
    await app.press("id:skill-app-next")
    await app.waitFor("id:skill-markdown")
    const same = ["back", "via file", "reselect"].includes(action)
    expect(app.value("id:skill-id")).toBe(same ? "daily-inbox" : linked.id)
    expect(app.value("id:skill-markdown") === markdown).toBe(same)
    expect(writeRequests(app)).toEqual([])
    expect(JSON.stringify(app.storage()).includes("daily-inbox")).toBe(false)
  })
}

for (const change of ["target", "status", "alias", "declaration"]) {
  test("changed app " + change + " cannot approve an install", async () => {
    let revised = false
    const app = await linkedEditor({
      [servers]: () => ({ body: { servers: [server(revised && change === "status" ? "stopped" : "ready",
        revised && change === "target" ? "other" : "original")] } }),
      [toolList]: () => tools(revised && change === "alias" ? "renamed" : "original"),
      ["POST " + preview]: { body: { skill: change === "declaration" ? { ...linked, tool_refs: ["extra"] } : linked } },
    })
    if (change === "declaration") await app.press("id:skill-preview")
    else {
      await inspect(app)
      revised = true
      await app.press("id:skill-install")
    }
    await app.waitFor("id:skill-import-error")
    expect(app.shows("id:skill-install")).toBe(false)
    expect(writeRequests(app).map(item => item.url)).toEqual([preview])
  })
}

test("readback cannot confirm a connected app that moved while the install was in flight", async () => {
  let changed = false
  const handlers = routes(linked)
  const installRoute = handlers["POST " + install]
  const app = await linkedEditor({
    ...handlers,
    [servers]: () => ({ body: { servers: [server("ready", changed ? "replaced" : "original")] } }),
    ["POST " + install]: (request) => {
      changed = true
      if (typeof installRoute !== "function") throw Error()
      return installRoute(request)
    },
  })
  await inspect(app)
  await app.press("id:skill-enable")
  await app.press("id:skill-install")
  await app.waitFor("id:catalog-error")
  expect(app.shows("id:skill-added")).toBe(false)
  expect(app.shows("id:skill-apply")).toBe(false)
  expect(writeRequests(app).map(item => item.url)).toEqual([preview, install])
})

for (const phase of ["preview", "install"]) {
  test("an interrupted owner check keeps a pasted document for an explicit new preview · " + phase, async () => {
    const id = "my-planning-notes"
    let offline = false
    const app = await fileEditor({
      ...routes({ ...skill, id }),
      [api + "bootstrap"]: () => offline ? { status: 503, body: { error: "private-details" } } : bootstrap,
    }, 392)
    await app.type("id:skill-markdown", content)
    await app.clear("id:skill-id")
    await app.type("id:skill-id", id)
    if (phase === "install") {
      await inspect(app)
      await app.press("id:skill-enable")
    }
    offline = true
    await app.press("id:skill-" + phase)
    await app.waitUntil(() => app.shows("id:skill-import-error") || app.shows("id:catalog-error"))
    expect(writeRequests(app).map(item => item.url)).toEqual(phase === "preview" ? [] : [preview])
    expect(app.value("id:skill-markdown")).toBe(content)
    expect(app.value("id:skill-id")).toBe(id)
    expect(app.shows("id:skill-install")).toBe(false)
    expect(app.texts().some(t => t.includes("Nothing was submitted"))).toBe(true)
    expect(app.texts().join("").includes("private-details")).toBe(false)
    offline = false
    await inspect(app)
    expect(writeRequests(app).every(r => r.url === preview)).toBe(true)
    await app.press("id:skill-install")
    await app.waitFor("id:skill-added")
    expect(writeRequests(app).filter(r => r.url === install).map(r => JSON.parse(r.body!)))
      .toEqual([{ id, markdown: content, enabled: false }])
  })

  test("owner revoked before " + phase + " hides the draft and never posts it", async () => {
    let allowed = true
    const app = await fileEditor({ [api + "bootstrap"]: () => allowed ? bootstrap : { status: 403 } })
    await choose(app)
    if (phase === "install") await inspect(app)
    allowed = false
    await app.press("id:skill-" + phase)
    await app.waitFor("id:catalog-error")
    expect(app.shows("id:skill-markdown")).toBe(false)
    expect(app.shows("id:skill-import-dialog")).toBe(false)
    expect(app.shows("id:catalog-detail")).toBe(false)
    expect(writeRequests(app).map(item => item.url)).toEqual(phase === "preview" ? [] : [preview])
  })
}

test("a cancelled preview ignores late results, even after opening a new import", async () => {
  const app = await fileEditor({ ["POST " + preview]: { body: { skill }, delay: 1400 } })
  await choose(app)
  await app.press("id:skill-preview")
  await app.waitUntil(() => writeRequests(app).length === 1)
  await app.press("id:skill-import-cancel")
  await enter(app)
  await app.wait(1500)
  expect(app.shows("id:skill-from-file")).toBe(true)
  expect(app.shows("id:skill-install")).toBe(false)
  expect(writeRequests(app).map(item => item.url)).toEqual([preview])
})

test("a new login during the same origin's install check retires the editor and the old request", async () => {
  let pause = false, started = false, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const app = await open("./SkillLoginFixture.tsx", {
    platform: "macos", width: 392, height: 620, network: network({
      ...routes(),
      [api + "bootstrap"]: async () => {
        if (pause && !started) { started = true; await gate }
        return bootstrap
      },
    }),
  })
  await app.press("id:tab-skills")
  await enter(app)
  await app.press("id:skill-from-file")
  await app.type("id:skill-markdown", content)
  await inspect(app)
  pause = true
  await app.press("id:skill-install")
  try {
    await app.waitUntil(() => started)
    await app.keyboard.press("mod+j")
    await app.waitUntil(() => app.storage()["test.login"] === "replaced")
  } finally { release() }
  await app.waitUntil(() => app.shows("id:catalog-error") || app.shows("id:skill-added"))
  expect(app.shows("id:skill-import-dialog")).toBe(false)
  expect(app.enabled("id:skill-import")).toBe(false)
  await app.press("id:catalog-refresh")
  await enter(app)
  await app.press("id:skill-from-file")
  expect(app.value("id:skill-markdown")).toBe("")
  expect(writeRequests(app).map(r => r.url)).toEqual([preview])
})

test("an origin change during the owner check prevents dispatch of the reviewed draft", async () => {
  let delayed = false
  const app = await openSkills({ ...routes(), [api + "bootstrap"]: () => delayed ? { ...bootstrap, delay: 1450 } : bootstrap })
  await app.press("id:queue-host")
  await enter(app)
  await app.press("id:skill-from-file")
  await choose(app)
  await inspect(app)
  delayed = true
  await app.press("id:skill-install")
  await app.waitFor("id:catalog-error")
  await app.wait(1500)
  expect(app.shows("id:skill-import-dialog")).toBe(false)
  expect(app.texts().join("").includes(skill.prompt)).toBe(false)
  expect(writeRequests(app).map(item => item.url)).toEqual([preview])
})

for (const result of ["lost", "different", "unlisted", "enabled", "shadowed"]) {
  test("the " + result + " installation outcome never retries or shows success before a fresh read", async () => {
    const app = await fileEditor(result === "shadowed" ? routes(skill, "project") : result === "enabled" ? { [section]: typed([]) } : {
      ["POST " + install]: result === "lost" ? { status: 503, body: { error: "do-not-display" } } :
        { body: { skill: result === "different" ? { ...skill, id: "wrong" } : skill } },
    })
    await choose(app)
    await inspect(app)
    await app.press("id:skill-install")
    await app.waitFor("id:catalog-error")
    expect(app.shows("id:skill-added")).toBe(false)
    expect(app.enabled("id:skill-import")).toBe(false)
    expect(app.texts().join("").includes("do-not-display")).toBe(false)
    await app.press("id:catalog-refresh")
    await app.waitUntil(() => app.enabled("id:skill-import"))
    expect(writeRequests(app).map(item => item.url)).toEqual([preview, install])
  })
}

test("an unavailable preview and an occupied ID leave an editable document and no write", async () => {
  for (const status of [404, 409, 412]) {
    const app = await fileEditor({ ["POST " + preview]: { status, body: { error: "private-detail" } } })
    await choose(app)
    await app.press("id:skill-preview")
    await app.waitFor("id:skill-import-error")
    expect(app.value("id:skill-markdown")).toBe(content)
    expect(app.shows("id:skill-install")).toBe(false)
    expect(app.texts().join("").includes("private-detail")).toBe(false)
    expect(writeRequests(app).map(item => item.url)).toEqual([preview])
  }
})

for (const [locale, label] of [
  ["zh-CN", "技能 ID"], ["zh-TW", "技能 ID"], ["en-US", "Skill ID"], ["ja-JP", "スキル ID"],
  ["fr-FR", "ID de la compétence"], ["hi-IN", "स्किल ID"],
]) {
  test("compact Markdown preview and install controls fit in " + locale, async () => {
    const app = await fileEditor({}, 382, locale)
    await app.waitFor("text:" + label)
    await choose(app)
    for (const phase of ["preview", "install"]) {
      const dialog = app.layout("id:skill-import-dialog")!
      const rect = app.layout("id:skill-" + phase)!
      expect(dialog.x >= 0 && dialog.x + dialog.width <= 383 && dialog.y >= 0 && dialog.y + dialog.height <= 621).toBe(true)
      expect(rect.x >= dialog.x && rect.x + rect.width <= dialog.x + dialog.width + 1 && rect.width > 20 &&
        rect.y + rect.height <= dialog.y + dialog.height + 1).toBe(true)
      if (phase === "preview") await inspect(app)
    }
    await app.press("id:skill-import-cancel")
    expect(writeRequests(app).map(item => item.url)).toEqual([preview])
  })
}

async function settingsImport(extra: Routes = {}) {
  const app = await open("./App.tsx", {
    platform: "macos", width: 1200, height: 900, storage: { "lotus.backend": origin },
    network: network({
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
      [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      ...extra,
    }),
  })
  await app.waitUntil(() => app.enabled("id:message-input"))
  await app.type("id:message-input", "keep this message")
  await app.press("id:show-settings")
  await app.waitFor("id:tab-skills")
  await app.press("id:tab-skills")
  await enter(app)
  return app
}

test("the real settings flow links unavailable apps to MCP without losing the chat draft", async () => {
  const app = await settingsImport()
  await app.press("id:skill-from-app")
  await app.waitUntil(() => app.enabled("id:skill-mcp"))
  await app.press("id:skill-mcp")
  await app.waitFor("id:catalog-mcp")
  expect(app.shows("id:skill-import-dialog")).toBe(false)
  await app.press("id:settings-back")
  await app.waitFor("id:message-input")
  expect(app.value("id:message-input")).toBe("keep this message")
  expect(writeRequests(app)).toEqual([])
})

for (const way of ["escape", "backdrop"]) {
  test("settings keeps a pending install visible through " + way + " and lets the user fix a duplicate ID", async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const app = await settingsImport({
      ...routes(), ["POST " + install]: async () => { await gate; return { status: 409 } },
    })
    const dismiss = () => way === "escape" ? app.keyboard.press("escape")
      : app.press("id:skill-import-backdrop", { position: { x: 4, y: 4 } })
    await app.press("id:skill-from-file")
    await app.type("id:skill-markdown", content)
    await inspect(app)
    await app.press("id:skill-install")
    await app.waitUntil(() => writeRequests(app).length === 2)
    try {
      expect(app.enabled("id:skill-import-cancel")).toBe(false)
      await dismiss()
      expect(app.shows("id:skill-import-dialog")).toBe(true)
    } finally { release() }
    await app.waitFor("id:skill-import-error")
    expect(app.value("id:skill-markdown")).toBe(content)
    await app.clear("id:skill-id")
    await app.type("id:skill-id", "free-id")
    expect(app.enabled("id:skill-preview")).toBe(true)
    await dismiss()
    await app.waitUntil(() => !app.shows("id:skill-import-dialog") && app.enabled("id:skill-import"))
    expect(app.enabled("id:catalog-refresh")).toBe(true)
    await app.press("id:settings-back")
    await app.waitFor("id:message-input")
    expect(app.value("id:message-input")).toBe("keep this message")
    expect(writeRequests(app).map(r => r.url)).toEqual([preview, install])
  })
}
