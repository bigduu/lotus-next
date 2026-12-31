import { expect, open, test, type OpenOptions } from "nsh/test"
import { chooseImportedModel } from "./composerHarness"
import { managedOrigin } from "./Transport"

const base = managedOrigin + "/api/v1/"
const endpoint = base + "sessions/one"
const session = {
  id: "one",
  title: "Restored chat",
  kind: "root",
  parent_session_id: null,
  running_child_count: 0,
  root_mode_birth_token: "1b".repeat(32),
  root_mode_transition_epoch: 0,
  created_at: "2026-04-19T12:00:00Z",
  activity: "idle",
  last_run_status: "error",
  is_running: false,
  thinking_mode: "standard",
  root_orchestration_only: false,
  permission_mode: "default",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
  model_ref: { provider: "old", model: "sample" },
  reasoning_effort: "high",
  message_count: 1,
}
const replacement = { provider: "replacement", model: "sample" }

function launch(
  mode: "empty" | "same-name" | "conflict" | "side", birth = () => session.root_mode_birth_token,
  storage: Record<string, string> = {}, created: () => string | undefined = () => session.created_at,
  clock?: OpenOptions["clock"],
) {
  let changed = mode === "side"
  const catalog = mode !== "empty"
  return open("./ImportedChatFixture.tsx", {
    width: 900, height: 720, platform: "macos",
    clipboard: "untouched", clock,
    storage: { "lotus.preferences.v1": JSON.stringify({ completion: true }), ...storage },
    network: {
      [base + "chat/draft-completion"]: { body: { suffix: " not expected" } },
      [base + "bootstrap"]: { body: {
        schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
        auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
        capabilities: [],
      } },
      [base + "sessions?kind=root&limit=60&offset=0"]: { body: {
        sessions: [session], total: 1, features: mode === "side" ? ["session_side_chat"] : [],
      } },
      [endpoint + "/side-chat"]: { body: { source_generation: "one", side_chat: null } },
      ["POST " + endpoint + "/side-chat/turns"]: { error: "lost" },
      [base + "execute/defaults"]: { body: catalog ? replacement : {} },
      [managedOrigin + "/v1/bamboo/provider-catalog"]: { body: {
        providers: catalog ? [{ id: "replacement", display_name: "Local", enabled: true }] : [],
        models: catalog ? [{ reference: replacement }] : [],
      } },
      [endpoint]: () => ({
        headers: { etag: changed ? '"3"' : '"2"' },
        body: { session: { ...session, created_at: created(), root_mode_birth_token: birth(), model_ref: changed ? replacement : session.model_ref } },
      }),
      [base + "history/one"]: { body: {
        session_id: "one", projection: "messages", is_delta: false, truncated: false, total_message_count: 1,
        history_start_index: 0, next_before_message_id: null,
        messages: [{ id: "old", role: "assistant", content: "History", created_at: session.created_at }],
      } },
      [base + "respond/one/pending"]: { body: { has_pending_question: false } },
      ["PATCH " + endpoint]: (req) => {
        expect(new Headers(req.headers).get("if-match")).toBe('"2"')
        expect(JSON.parse(req.body!)).toEqual({ model_ref: replacement })
        if (mode === "conflict") return { status: 412, body: {} }
        changed = true
        return { headers: { etag: '"3"' }, body: { session: { ...session, model_ref: replacement } } }
      },
    },
  })
}

async function imported(mode: "empty" | "same-name" | "conflict") {
  const app = await launch(mode)
  await app.waitFor("id:imported-model-hint")
  await app.waitFor("text:Predictions on")
  await app.waitFor("text:Online")
  await app.type("id:message-input", "Keep the original draft")
  await app.wait(850)
  expect(app.enabled("id:send")).toBe(false)
  expect(app.shows("id:resume-turn")).toBe(false)
  await app.press("id:send-from-keyboard")
  expect(app.requests().some((r) => r.method === "POST" || r.method === "PATCH")).toBe(false)
  return app
}

for (const away of [false, true]) {
  test("return protects a detached draft until explicitly discarded, switched away=" + away, async () => {
    let birth = session.root_mode_birth_token
    const app = await launch("empty", () => birth)
    await app.waitFor("text:Online")
    await app.waitFor("text:Return ready")
    await app.type("id:message-input", "Keep my old text")
    birth = "ac".repeat(32)
    await app.press("id:refresh-imported")
    await app.waitFor("id:copy-detached")
    await app.waitFor("text:Online")
    expect(app.value("id:message-input")).toBe("")
    if (away) {
      await app.press("id:switch-imported")
      await app.waitFor("text:Reopen chat")
      expect(app.shows("id:copy-detached")).toBe(false)
    }
    expect(app.shows("text:Return blocked")).toBe(true)
    if (away) await app.press("id:switch-imported")
    await app.waitFor("id:drop-detached")
    await app.press("id:drop-detached")
    await app.waitFor("text:Return ready")
    expect(app.requests().some(r => r.method === "POST")).toBe(false)
  })

  test("return protects a lost side receipt even with an empty question, switched away=" + away, async () => {
    const app = await launch("side")
    await app.waitUntil(() => app.shows("id:side-question") && app.enabled("id:side-question"))
    await app.waitFor("text:Return ready")
    await app.type("id:side-question", "receipt outstanding")
    await app.waitUntil(() => app.enabled("id:side-send"))
    await app.press("id:side-send")
    await app.waitFor("id:side-acknowledge")
    await app.clear("id:side-question")
    expect(app.value("id:side-question")).toBe("")
    if (away) {
      await app.press("id:switch-imported")
      await app.waitFor("text:Reopen chat")
    }
    expect(app.shows("text:Return blocked")).toBe(true)
    if (away) await app.press("id:switch-imported")
    await app.waitFor("id:side-acknowledge")
    await app.press("id:side-acknowledge")
    await app.press("id:confirm")
    await app.waitFor("text:Return ready")
    expect(app.requests().filter(r => r.method === "POST" && r.url === endpoint + "/side-chat/turns").length).toBe(1)
  })

  test("return protects an unsent side quote until it is removed, switched away=" + away, async () => {
    const app = await launch("side")
    await app.waitUntil(() => app.shows("id:side-question") && app.enabled("id:side-question"))
    await app.waitFor("text:Return ready")
    await app.press("id:quote-message")
    await app.waitFor("text:History")
    await app.press("text:History")
    if (away) {
      await app.press("id:switch-imported")
      await app.waitFor("text:Reopen chat")
    }
    expect(app.shows("text:Return blocked")).toBe(true)
    if (away) await app.press("id:switch-imported")
    await app.waitUntil(() => app.shows("id:side-question") && app.enabled("id:side-question"))
    await app.press("id:quote-message")
    await app.press("text:不引用消息")
    await app.waitFor("text:Return ready")
    expect(app.requests().some(r => r.method === "POST")).toBe(false)
  })
}

async function replaceable(clock?: OpenOptions["clock"]) {
  let birth = session.root_mode_birth_token
  const app = await launch("side", () => birth, {}, undefined, clock)
  await app.waitUntil(() => app.shows("id:side-question") && app.enabled("id:side-question"))
  await app.waitFor("text:Return ready")
  const replace = async (byte = "ac") => {
    birth = byte.repeat(32)
    await app.press("id:refresh-imported")
    await app.waitFor("text:birth-" + byte.repeat(2))
    await app.waitUntil(() => app.shows("id:side-question") && app.enabled("id:side-question"))
  }
  return { app, replace }
}

for (const mode of ["unsent", "unchanged", "cleared", "edited"] as const) {
  test("a replacement isolates a side question and its unresolved delivery, " + mode, async () => {
    const { app, replace } = await replaceable()
    await app.press("id:quote-message")
    await app.press("text:History")
    await app.type("id:side-question", "private question")
    if (mode !== "unsent") {
      await app.waitUntil(() => app.enabled("id:side-send"))
      await app.press("id:side-send")
      await app.waitFor("id:side-acknowledge")
      if (mode !== "unchanged") await app.clear("id:side-question")
      if (mode === "edited") await app.type("id:side-question", "private follow-up")
    }
    await replace()
    expect(app.shows("text:Return blocked")).toBe(true)
    expect(app.shows("id:detached-delivery-unknown")).toBe(mode !== "unsent")
    expect(app.shows("id:side-acknowledge")).toBe(false)
    expect(app.enabled("id:side-send")).toBe(false)
    expect(app.value("id:side-question")).toBe("")
    expect(app.value("id:message-input")).toBe("")
    expect(app.shows("text:History")).toBe(false)
    await app.press("id:switch-imported")
    await app.waitFor("text:Reopen chat")
    expect(app.shows("text:Return blocked")).toBe(true)
    expect(app.shows("id:copy-detached")).toBe(false)
    await app.press("id:switch-imported")
    await app.waitFor("text:birth-acac")
    expect(app.clipboard()).toBe("untouched")
    expect(app.texts().join("").includes("private")).toBe(false)
    expect(JSON.stringify(app.storage()).includes("private")).toBe(false)
    await app.press("id:copy-detached")
    await app.waitUntil(() => app.clipboard() !== "untouched")
    const copy = app.clipboard() ?? ""
    expect(copy.split("private question").length).toBe(2)
    expect(copy.includes("private follow-up")).toBe(mode === "edited")
    expect(copy.includes("History")).toBe(false)
    expect(copy.includes("source_generation")).toBe(false)
    await app.press("id:drop-detached")
    expect(app.shows("id:cancel")).toBe(true)
    await app.press("id:cancel")
    expect(app.shows("text:Return blocked")).toBe(true)
    await app.press("id:drop-detached")
    await app.press("id:confirm")
    await app.waitFor("text:Return ready")
    expect(app.requests().filter(r => r.method === "POST").length).toBe(mode === "unsent" ? 0 : 1)
  })
}

test("consecutive replacements keep both main drafts and separate side edits", async () => {
  // Change the actor before an eligible editor's prediction debounce.
  // Cross it after each replacement so stale timers still fail this test.
  const { app, replace } = await replaceable({})
  await app.waitFor("text:Predictions on")
  await app.type("id:message-input", "first original")
  await replace()
  await app.clock!.fastForward(850)
  await app.type("id:message-input", "next original")
  await app.type("id:side-question", "next side draft")
  await replace("cd")
  await app.clock!.fastForward(850)
  await app.press("id:copy-detached")
  await app.waitUntil(() => app.clipboard() !== "untouched")
  const copy = app.clipboard() ?? ""
  for (const text of ["first original", "next original", "next side draft"]) expect(copy.includes(text)).toBe(true)
  expect(app.shows("id:detached-delivery-unknown")).toBe(false)
  expect(app.requests().some(r => r.method === "POST")).toBe(false)
})

test("replacement cannot edit or erase the original text backup", async () => {
  const { app, replace } = await replaceable()
  const key = "lotus.composer.recovery.v1"
  await app.type("id:message-input", "old editor")
  await app.waitUntil(() => !!app.storage()[key])
  const stored = app.storage()[key]
  await replace()
  await app.waitFor("id:copy-detached")
  await app.wait(350)
  expect(app.storage()[key]).toBe(stored)
  expect(app.clipboard()).toBe("untouched")
})

test("a replaced retry with no new text can be reviewed and dismissed without copying history", async () => {
  const { app, replace } = await replaceable()
  await app.press("id:pending-retry")
  await replace()
  expect(app.shows("text:Return blocked")).toBe(true)
  expect(app.shows("id:detached-delivery-unknown")).toBe(true)
  expect(app.shows("id:copy-detached")).toBe(false)
  await app.press("id:switch-imported")
  await app.press("id:switch-imported")
  await app.waitFor("text:birth-acac")
  await app.press("id:drop-detached")
  await app.press("id:confirm")
  await app.waitFor("text:Return ready")
  expect(app.clipboard()).toBe("untouched")
  expect(app.requests().some(r => r.method === "POST")).toBe(false)
})

test("a quote alone cannot carry a server excerpt to the replacement", async () => {
  const { app, replace } = await replaceable()
  await app.press("id:quote-message")
  await app.press("text:History")
  await replace()
  expect(app.shows("text:Return ready")).toBe(true)
  expect(app.shows("id:copy-detached")).toBe(false)
  expect(app.shows("text:History")).toBe(false)
  expect(app.clipboard()).toBe("untouched")
})

test("a new profile on the same origin cannot adopt an earlier delivery when reconnecting", async () => {
  let birth = session.root_mode_birth_token
  const app = await launch("side", () => birth)
  await app.waitUntil(() => app.shows("id:side-question") && app.enabled("id:side-question"))
  await app.type("id:side-question", "first profile only")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitFor("id:side-acknowledge")
  await app.clear("id:side-question")
  birth = "cc".repeat(32)
  await app.press("id:other-profile")
  await app.press("id:reconnect")
  await app.waitFor("text:birth-cccc")
  expect(app.shows("id:copy-detached")).toBe(false)
  expect(app.shows("id:detached-delivery-unknown")).toBe(false)
  expect(app.shows("id:side-acknowledge")).toBe(false)
  expect(app.clipboard()).toBe("untouched")
  await app.waitFor("text:Return ready")
  // Only the original profile may review its own receipt.
  birth = session.root_mode_birth_token
  await app.press("id:other-profile")
  await app.press("id:reconnect")
  await app.waitFor("text:birth-1b1b")
  await app.waitFor("id:side-acknowledge")
  expect(app.shows("text:Return blocked")).toBe(true)
  expect(app.requests().filter(r => r.method === "POST").length).toBe(1)
})

for (const change of ["lose-owner", "other-profile"]) {
  test("a lost receipt cannot be reassigned to a replacement after " + change, async () => {
    const { app, replace } = await replaceable()
    await app.type("id:side-question", "a private question")
    await app.waitUntil(() => app.enabled("id:side-send"))
    await app.press("id:side-send")
    await app.waitFor("id:side-acknowledge")
    await app.press("id:" + change)
    // A host that disconnects on revocation can already have closed the pane.
    if (app.shows("text:Leave chat")) await replace()
    else expect(app.shows("text:Reopen chat")).toBe(true)
    expect(app.shows("id:copy-detached")).toBe(false)
    expect(app.shows("id:detached-delivery-unknown")).toBe(false)
    if (app.shows("id:side-question")) expect(app.value("id:side-question")).toBe("")
    expect(app.clipboard()).toBe("untouched")
    expect(app.requests().filter(r => r.method === "POST").length).toBe(1)
  })

  test("a detached draft cannot be copied after " + change, async () => {
    const { app, replace } = await replaceable()
    await app.type("id:message-input", "original text")
    await replace()
    await app.waitFor("id:copy-detached")
    await app.press("id:" + change)
    await app.waitFor("text:Reopen chat")
    expect(app.shows("id:copy-detached")).toBe(false)
    await app.press("id:switch-imported")
    await app.press("id:switch-imported")
    expect(app.shows("id:copy-detached")).toBe(false)
    expect(app.clipboard()).toBe("untouched")
  })
}

test("an old visit cannot read another profile's text before its owner reconnects", async () => {
  const key = "lotus.composer.recovery.v1"
  const record = JSON.stringify([{
    origin: managedOrigin, resource: "one", actor: "b".repeat(32) + ":" + session.root_mode_birth_token,
    created: session.created_at, value: "second owner's local note", at: Date.now() - 1000,
  }])
  const app = await launch("side", undefined, { [key]: record })
  await app.waitFor("text:birth-1b1b")
  expect(app.value("id:message-input")).toBe("")
  await app.press("id:other-profile")
  await app.press("id:switch-imported")
  await app.press("id:switch-imported")
  if (app.shows("text:Leave chat")) await app.waitFor("text:birth-1b1b")
  expect(app.value("id:message-input")).toBe("")
  expect(app.storage()[key]).toBe(record)
  await app.press("id:reconnect")
  await app.waitUntil(() => app.value("id:message-input") === "second owner's local note")
  expect(app.requests().some(request => request.method === "POST")).toBe(false)
})

test("a revoked visit cannot reopen or submit stored editors from the previous profile", async () => {
  const { app } = await replaceable()
  const main = "profile A main draft", side = "profile A side draft"
  await app.type("id:message-input", main)
  await app.type("id:side-question", side)
  await app.press("id:switch-imported")
  await app.press("id:other-profile")
  await app.press("id:switch-imported")
  expect(app.value("id:message-input")).toBe("")
  expect(app.shows("id:side-question")).toBe(false)
  await app.press("id:send-from-keyboard")
  expect(app.requests().some(request => request.method === "POST")).toBe(false)
  await app.press("id:reconnect")
  await app.waitFor("text:birth-1b1b")
  expect(app.value("id:message-input")).toBe("")
  expect(app.value("id:side-question")).toBe("")
  await app.press("id:other-profile")
  await app.press("id:reconnect")
  await app.waitFor("text:birth-1b1b")
  expect(app.value("id:message-input")).toBe(main)
  expect(app.value("id:side-question")).toBe(side)
})

test("a revoked visit cannot erase an unresolved original with another identity change", async () => {
  const { app, replace } = await replaceable()
  await app.type("id:side-question", "preserve the original question")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitFor("id:side-acknowledge")
  await replace()
  await app.waitFor("id:detached-delivery-unknown")
  await app.press("id:other-profile")
  if (app.shows("text:Leave chat")) await replace("dd")
  expect(app.shows("id:copy-detached")).toBe(false)
  await app.press("id:other-profile")
  await app.press("id:reconnect")
  await app.waitFor("id:detached-delivery-unknown")
  expect(app.shows("text:Return blocked")).toBe(true)
  await app.press("id:copy-detached")
  await app.waitUntil(() => app.clipboard() === "preserve the original question")
  expect(app.requests().filter(request => request.method === "POST").length).toBe(1)
})

test("learning a creation time cannot rebind edits from the previous undated chat", async () => {
  let time: string | undefined
  const key = "lotus.composer.recovery.v1"
  const app = await launch("side", undefined, {}, () => time)
  await app.waitFor("text:birth-1b1b")
  await app.type("id:message-input", "undated original")
  await app.waitUntil(() => !!app.storage()[key])
  const saved = app.storage()[key]
  time = session.created_at
  await app.press("id:refresh-imported")
  await app.waitFor("id:copy-detached")
  expect(app.value("id:message-input")).toBe("")
  await app.press("id:copy-detached")
  await app.waitUntil(() => app.clipboard() === "undated original")
  expect(app.storage()[key]).toBe(saved)
  expect(app.requests().some(request => request.method === "POST")).toBe(false)
})

test("visiting another chat during profile loss cannot erase a detached receipt", async () => {
  const { app, replace } = await replaceable()
  await app.type("id:side-question", "do not repeat")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitFor("id:side-acknowledge")
  await app.clear("id:side-question")
  await replace()
  await app.waitFor("id:detached-delivery-unknown")
  await app.press("id:other-profile")
  await app.press("id:switch-imported")
  await app.press("id:switch-imported")
  expect(app.shows("id:copy-detached")).toBe(false)
  expect(app.clipboard()).toBe("untouched")
  await app.press("id:other-profile")
  await app.press("id:reconnect")
  await app.waitFor("text:birth-acac")
  await app.waitFor("id:detached-delivery-unknown")
  expect(app.shows("text:Return blocked")).toBe(true)
  await app.press("id:copy-detached")
  await app.waitUntil(() => app.clipboard() === "do not repeat")
  expect(app.requests().filter(request => request.method === "POST").length).toBe(1)
})

test("a slash command must not replace a side draft edited after a lost receipt", async () => {
  const app = await launch("side")
  await app.waitUntil(() => app.shows("id:side-question") && app.enabled("id:side-question"))
  await app.type("id:side-question", "first question")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitFor("id:side-acknowledge")
  await app.clear("id:side-question")
  await app.type("id:side-question", "unfinished follow-up")
  await app.type("id:message-input", "/side second")
  await app.waitUntil(() => app.enabled("id:send"))
  await app.press("id:send")
  expect(app.shows("id:side-acknowledge")).toBe(true)
  expect(app.value("id:side-question")).toBe("unfinished follow-up")
  expect(app.value("id:message-input")).toBe("/side second")
  expect(app.requests().filter(r => r.method === "POST" && r.url === endpoint + "/side-chat/turns").length).toBe(1)
})

test("an imported conversation without a provider leads to setup and never submits on Enter", async () => {
  const app = await imported("empty")
  await app.press("id:imported-model-setup")
  await app.waitFor("text:providers")
  expect(app.value("id:message-input")).toBe("Keep the original draft")
})

for (const mode of ["same-name", "conflict"] as const) {
  test("imported chats require the chosen provider identity even for the same model name: " + mode, async () => {
    const app = await imported(mode)
    await chooseImportedModel(app, "id:model-option-replacement-sample")
    await app.waitUntil(() => app.requests().some((r) => r.method === "PATCH") && app.enabled("id:model-effort-picker"))
    await app.waitUntil(() => app.count("id:imported-model-hint") === (mode === "conflict" ? 1 : 0))
    if (mode === "same-name") {
      await app.waitUntil(() => app.enabled("id:send"))
      await app.waitFor("id:resume-turn")
    } else {
      expect(app.enabled("id:send")).toBe(false)
      expect(app.shows("id:resume-turn")).toBe(false)
    }
    expect(app.value("id:message-input")).toBe("Keep the original draft")
    expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(1)
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  })
}

test("a detached receipt still blocks its suspended profile and never the replacement on the same port", async () => {
  const { app, replace } = await replaceable()
  await app.type("id:side-question", "review this receipt")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitFor("id:side-acknowledge")
  await app.clear("id:side-question")
  await replace()
  await app.waitFor("id:detached-delivery-unknown")
  await app.press("id:other-profile")
  await app.waitFor("text:Reopen chat")
  expect(app.shows("id:copy-detached")).toBe(false)
  await app.press("id:reconnect")
  await app.waitFor("text:birth-acac")
  await app.waitFor("text:Return ready")
  expect(app.shows("id:copy-detached")).toBe(false)
  expect(app.shows("id:detached-delivery-unknown")).toBe(false)
  await app.press("id:other-profile")
  await app.waitFor("text:Reopen chat")
  // The main pane might be ready to return before a split pane reconnects.
  expect(app.shows("text:Return blocked")).toBe(true)
  expect(app.shows("id:copy-detached")).toBe(false)
  await app.press("id:reconnect")
  await app.waitFor("text:birth-acac")
  await app.waitFor("id:detached-delivery-unknown")
  expect(app.shows("text:Return blocked")).toBe(true)
  expect(app.value("id:side-question")).toBe("")
  expect(app.clipboard()).toBe("untouched")
  await app.press("id:copy-detached")
  await app.waitUntil(() => app.clipboard() === "review this receipt")
  expect(app.requests().filter(request => request.method === "POST").length).toBe(1)
  expect(JSON.stringify(app.storage()).includes("review this receipt")).toBe(false)
})
