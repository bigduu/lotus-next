import { expect, open, test, type App } from "nsh/test"
import {
  api, bootstrap, callable, first, inventory, managed, network, openSkills, origin, second, section, typed, writeRequests,
} from "./skillHarness"

const choose = async (app: App, index: number) => {
  await app.waitFor("id:catalog-card-" + index)
  await app.press("id:catalog-card-" + index)
  await app.waitFor("id:catalog-detail")
}
async function filterStatus(app: App, status: "enabled" | "disabled" = "enabled") {
  await app.waitFor("id:catalog-card-2")
  await app.press("id:catalog-filter")
  await app.waitFor("role:option[Enabled]")
  await app.keyboard.press("down")
  if (status === "disabled") await app.keyboard.press("down")
  await app.keyboard.press("enter")
  await app.waitUntil(() => !app.shows("id:catalog-card-2"))
}
async function toggle(app: App) {
  await app.waitUntil(() => app.enabled("id:catalog-toggle"))
  await app.press("id:catalog-toggle")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
}

test("management separates usage, exact-server tool names, original text, quality and read-only facts", async () => {
  const app = await openSkills()
  await app.waitFor("text:Read mail")
  expect(app.shows("text:wrong server")).toBe(false)
  expect(app.shows("text:Only letters")).toBe(false)
  await app.press("id:skill-tab-instructions")
  await app.waitFor("text:Only letters")
  await app.press("id:skill-tab-quality")
  await app.waitFor("text:Quality guide 81/100")
  await app.waitFor("text:Line 1 · Add context")
  await choose(app, 1)
  await app.waitFor("text:Edit prose")
  expect(app.shows("text:Only letters")).toBe(false)
  await choose(app, 2)
  expect(app.shows("id:skill-tab-instructions")).toBe(false)
  expect(app.shows("id:catalog-toggle")).toBe(false)
  expect(app.shows("id:skill-apply")).toBe(false)
  await app.type("id:catalog-search", "mail")
  await app.waitUntil(() => !app.shows("id:catalog-card-1"))
  expect(app.shows("text:Write letters")).toBe(true)
  expect(writeRequests(app)).toEqual([])
})

test("connected app filters use exact app identity and passive cards hide sensitive labels", async () => {
  const app = await openSkills({
    [managed]: { body: { ...inventory, management: { entries: [
      { ...inventory.management.entries[0], name: "password = do-not-display", description: "https://private.invalid" },
      ...inventory.management.entries.slice(1),
    ] } } },
  })
  await app.waitFor("id:catalog-card-2")
  await app.press("id:skill-source")
  await app.keyboard.press("end")
  await app.keyboard.press("enter")
  await app.waitUntil(() => !app.shows("id:catalog-card-1"))
  await app.waitFor("text:Read mail")
  expect(app.shows("text:Value hidden")).toBe(true)
  expect(app.texts().join("").includes("do-not-display")).toBe(false)
  expect(app.texts().join("").includes("private.invalid")).toBe(false)
  await app.press("id:catalog-reset")
  await app.waitFor("id:catalog-card-2")
})

test("revoked tool details remove the management page until an authorized refresh", async () => {
  let allowed = false
  const app = await openSkills({
    [api + "mcp/servers/mail/tools"]: () => allowed ? { body: { tools: [] } } : { status: 403 },
  })
  await app.waitFor("id:catalog-error")
  expect(app.shows("id:catalog-card-0")).toBe(false)
  expect(app.shows("id:catalog-detail")).toBe(false)
  allowed = true
  await app.press("id:catalog-refresh")
  await app.waitFor("id:catalog-detail")
  await app.waitFor("text:Write letters")
  expect(writeRequests(app)).toEqual([])
})

test("only the disabled field is patched and the filtered-out skill stays selected until explicitly changed", async () => {
  let disabled: string[] | undefined
  const app = await openSkills({
    [section]: () => typed(disabled),
    ["PATCH " + section]: (request) => {
      disabled = JSON.parse(request.body!).changes.skills.disabled
      return typed(disabled)
    },
  })
  await filterStatus(app)
  await choose(app, 0)
  await toggle(app)
  await app.waitFor("id:skill-outside")
  expect(app.shows("text:Write letters")).toBe(true)
  expect(app.shows("id:catalog-card-1")).toBe(false)
  expect(JSON.parse(writeRequests(app)[0].body!)).toEqual({
    base: { skills: { disabled: null } }, changes: { skills: { disabled: ["writer"] } },
  })
  await choose(app, 0)
  expect(app.shows("id:skill-outside")).toBe(false)
  expect(app.shows("text:Edit prose")).toBe(true)
  await app.press("id:skill-undo")
  await app.press("id:confirm")
  await app.waitUntil(() => writeRequests(app).length === 2 && app.enabled("id:catalog-toggle"))
  expect(app.shows("text:Edit prose")).toBe(true)
  expect(JSON.parse(writeRequests(app)[1].body!)).toEqual({
    base: { skills: { disabled: ["writer"] } }, changes: { skills: { disabled: [] } },
  })
  expect(app.requests().some((item) => item.url === api + "bamboo/config")).toBe(false)
})

for (const enabled of [true, false]) {
  test("another window already " + (enabled ? "enabled" : "disabled") + " the skill before confirmation", async () => {
    let disabled = enabled ? [first.id] : []
    const app = await openSkills({ [section]: () => typed(disabled) }, 392)
    await filterStatus(app, enabled ? "disabled" : "enabled")
    await choose(app, 0)
    await app.press("id:catalog-toggle")
    await app.waitFor("id:confirm")
    disabled = enabled ? [] : [first.id]
    await app.press("id:confirm")
    await app.waitFor("id:skill-outside")
    expect(app.shows("text:" + first.description)).toBe(true)
    expect(writeRequests(app)).toEqual([])
    expect(app.shows("id:skill-undo")).toBe(false)
    expect(app.shows("text:Settings saved and verified")).toBe(false)
  })
}

test("an undo already applied elsewhere refreshes the original skill without offering a reverse write", async () => {
  let disabled: string[] = []
  const app = await openSkills({
    [section]: () => typed(disabled),
    ["PATCH " + section]: request => {
      disabled = JSON.parse(request.body!).changes.skills.disabled
      return typed(disabled)
    },
  }, 392)
  await filterStatus(app)
  await choose(app, 0)
  await toggle(app)
  await app.waitFor("id:skill-undo")
  expect(app.shows("id:skill-outside")).toBe(true)
  await app.press("id:skill-undo")
  await app.waitFor("id:confirm")
  disabled = []
  await app.press("id:confirm")
  await app.waitUntil(() => !app.shows("id:skill-outside") && app.enabled("id:catalog-toggle"))
  expect(writeRequests(app).map(r => r.url)).toEqual([section])
  expect(app.shows("id:skill-undo")).toBe(false)
  expect(app.shows("text:Settings saved and verified")).toBe(false)
})

test("a readback of an already changed skill still restores compact focus when its row disappears", async () => {
  let disabled: string[] = [], reads = 0, release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const app = await openSkills({
    [section]: async () => {
      if (++reads === 3) await gate
      return typed(disabled)
    },
  }, 392)
  await filterStatus(app)
  await choose(app, 0)
  disabled = [first.id]
  await toggle(app)
  try {
    await app.waitUntil(() => reads === 3)
    await app.press("id:skill-back")
    await app.waitFor("id:catalog-card-0")
  } finally { release() }
  await app.waitUntil(() => !app.shows("id:catalog-card-1") && app.enabled("id:catalog-refresh"))
  await app.keyboard.press("e")
  expect(app.value("id:catalog-search")).toBe("e")
  expect(app.shows("id:skill-undo")).toBe(false)
  expect(writeRequests(app)).toEqual([])
})

test("moving to another selection before dispatch cancels the old toggle", async () => {
  let reads = 0
  const app = await openSkills({
    [section]: () => ({ ...typed(), delay: ++reads > 1 ? 1400 : 0 }),
  })
  await choose(app, 0)
  await toggle(app)
  await app.waitUntil(() => reads === 2)
  await choose(app, 1)
  await app.waitUntil(() => app.enabled("id:catalog-toggle"))
  await app.waitFor("text:Edit prose")
  expect(writeRequests(app)).toEqual([])
})

for (const reopen of [true, false]) {
  test("a pending toggle respects later compact selection, reopen original=" + reopen, async () => {
    let disabled: string[] = ["unrelated"]
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const app = await openSkills({
      [section]: () => typed(disabled),
      ["PATCH " + section]: async () => {
        await held
        disabled = ["unrelated", first.id]
        return typed(disabled)
      },
    }, 420)
    await filterStatus(app)
    await choose(app, 0)
    await toggle(app)
    await app.waitUntil(() => writeRequests(app).length === 1)
    try {
      await app.press("id:skill-back")
      await choose(app, reopen ? 0 : 1)
    } finally { release() }
    await app.waitFor("id:skill-undo")
    expect(app.shows("id:skill-outside")).toBe(reopen)
    expect(app.shows("text:" + (reopen ? first.description : second.description))).toBe(true)
    const body = JSON.parse(writeRequests(app)[0].body!)
    expect(body.changes.skills.disabled).toEqual(["unrelated", first.id])
    await app.press("id:skill-back")
    await app.waitFor("id:catalog-search")
  })
}

for (const action of ["return", "enable last", "move", "reset", "leave", "reject"] as const) {
  test("compact focus after leaving a pending skill toggle, " + action, async () => {
    const last = action === "enable last"
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let disabled = last ? [first.id] : []
    const app = await openSkills({
      [api + "prompt-presets"]: { body: { prompts: [{ id: "mail", is_default: true, name: "Mail", content: "Letters" }] } },
      [section]: () => typed(disabled),
      ["PATCH " + section]: async request => {
        await held
        if (action === "reject") return { status: 503 }
        disabled = JSON.parse(request.body!).changes.skills.disabled
        return typed(disabled)
      },
    }, 420)
    await filterStatus(app, last ? "disabled" : "enabled")
    await choose(app, 0)
    await toggle(app)
    await app.waitUntil(() => writeRequests(app).length === 1)
    await app.press("id:skill-back")
    await app.waitFor("id:catalog-card-0")
    if (action === "move") await app.keyboard.press("tab")
    if (action === "reset") await app.keyboard.press("shift+tab")
    if (action === "leave") {
      await app.press("id:tab-prompts")
      await app.waitFor("id:catalog-prompts")
      await app.waitFor("id:catalog-search")
      await app.type("id:catalog-search", "mail")
    }
    release()
    if (action === "leave") {
      await app.waitUntil(() => disabled.length === 1)
      await app.keyboard.press("s")
      expect(app.value("id:catalog-search")).toBe("mails")
      expect(app.shows("id:skill-undo")).toBe(false)
    } else {
      await app.waitFor(action === "reject" ? "id:catalog-error" : "id:skill-undo")
      expect(app.shows("id:catalog-detail")).toBe(false)
      expect(app.shows("id:catalog-card-1")).toBe(action === "reject")
      if (action === "return" || last) {
        expect(app.shows("id:catalog-empty")).toBe(last)
        await app.keyboard.press("e")
        expect(app.value("id:catalog-search")).toBe("e")
      } else {
        await app.keyboard.press("enter")
        if (action === "reset") await app.waitFor("id:catalog-card-2")
        else await app.waitFor("text:" + (action === "move" ? second : first).description)
      }
    }
    expect(writeRequests(app).length).toBe(1)
  })
}

for (const status of [403, 503]) {
  test("typed settings error " + status + " never reads the full configuration", async () => {
    const app = await openSkills({ [section]: { status } })
    await app.waitFor("id:catalog-error")
    expect(app.shows("id:catalog-toggle")).toBe(false)
    expect(app.requests().some((item) => item.url === api + "bamboo/config")).toBe(false)
  })
}

test("the same skill ID with changed instructions cannot authorize a toggle", async () => {
  let modified = false
  const app = await openSkills({ [managed]: () => ({ body: modified
    ? { ...inventory, skills: [{ ...first, prompt: "new instructions" }, second] }
    : inventory }) })
  await choose(app, 0)
  modified = true
  await toggle(app)
  await app.waitFor("id:catalog-error")
  expect(writeRequests(app)).toEqual([])
})

test("a 409 is not replayed and a successful response without readback is not accepted as a save", async () => {
  for (const status of [409, 200]) {
    const app = await openSkills({ ["PATCH " + section]: { status, ...typed([first.id]) } })
    await choose(app, 0)
    await toggle(app)
    await app.waitFor("id:catalog-error")
    expect(writeRequests(app).length).toBe(1)
    expect(app.shows("id:skill-undo")).toBe(false)
    expect(app.enabled("id:catalog-toggle")).toBe(false)
  }
})

test("a denied or superseded owner check cannot write or keep the previous server visible", async () => {
  for (const reconnect of [false, true]) {
    let blocked = false
    const app = await openSkills({
      [api + "bootstrap"]: () => blocked ? (reconnect ? { ...bootstrap, delay: 650 } : { status: 403 }) : bootstrap,
    })
    await choose(app, 0)
    blocked = true
    await toggle(app)
    if (reconnect) await app.press("id:switch-host")
    await app.waitFor("id:catalog-error")
    if (reconnect) await app.wait(800)
    expect(app.shows("text:Writer")).toBe(false)
    expect(app.shows("id:catalog-detail")).toBe(false)
    expect(writeRequests(app)).toEqual([])
  }
})

for (const [locale, filter, quality] of [
  ["zh-CN", "全部状态", "评分与建议"], ["zh-TW", "所有狀態", "評分與建議"],
  ["en-US", "All statuses", "Quality & suggestions"], ["ja-JP", "すべての状態", "評価と提案"],
  ["fr-FR", "Tous les états", "Évaluation et conseils"], ["hi-IN", "सभी स्थितियाँ", "स्कोर और सुझाव"],
]) {
  test("compact skills retain readable actions in " + locale, async () => {
    const app = await openSkills({}, 382, locale)
    await app.waitFor("text:" + filter)
    await choose(app, 0)
    await app.waitFor("text:" + quality)
    const detail = app.layout("id:catalog-detail")!
    for (const id of ["catalog-toggle", "skill-tab-quality", "skill-apply"]) {
      const control = app.layout("id:" + id)!
      expect(control.width > 15 && control.x >= detail.x && control.x + control.width <= detail.x + detail.width + 1).toBe(true)
    }
    await app.press("id:skill-back")
    await app.waitFor("id:catalog-search")
  })
}

test("applying to the actual draft verifies live instructions, confirms replacement and never submits", async () => {
  let altered = false, disabled: string[] = []
  const app = await open("./App.tsx", {
    platform: "macos", width: 1200, height: 900,
    storage: { "lotus.backend": origin },
    network: network({
      [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
      [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [origin + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
      [callable]: () => ({ body: { skills: [first, altered ? { ...second, prompt: "changed" } : second] } }),
      [section]: () => typed(disabled),
      ["PATCH " + section]: () => { disabled = [second.id]; return typed(disabled) },
    }),
  })
  const settings = async (index: number) => {
    await app.press("id:show-settings")
    await app.waitFor("id:tab-skills")
    await app.press("id:tab-skills")
    await choose(app, index)
    await app.waitUntil(() => app.enabled("id:skill-apply"))
  }
  await app.waitUntil(() => app.enabled("id:message-input"))
  await app.type("id:message-input", "leave this draft intact")
  await settings(0)
  await app.press("id:skill-apply")
  await app.waitFor("id:remove-skill-writer")
  await settings(1)
  altered = true
  await app.press("id:skill-apply")
  await app.waitFor("id:confirm")
  expect(app.texts().join("").includes("Writer · writer")).toBe(true)
  expect(app.texts().join("").includes("Writer · editor")).toBe(true)
  await app.press("id:confirm")
  await app.waitFor("id:catalog-error")
  altered = false
  await app.press("id:skill-apply")
  await app.press("id:confirm")
  await app.waitFor("id:remove-skill-editor")
  expect(app.shows("id:remove-skill-writer")).toBe(false)
  expect(app.value("id:message-input")).toBe("leave this draft intact")
  await settings(1)
  await toggle(app)
  await app.waitFor("id:skill-undo")
  await app.press("id:settings-back")
  await app.waitFor("id:message-input")
  expect(app.shows("id:remove-skill-editor")).toBe(false)
  expect(app.value("id:message-input")).toBe("leave this draft intact")
  expect(writeRequests(app).map((item) => item.url)).toEqual([section])
})
