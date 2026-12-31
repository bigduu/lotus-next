import { pendingReply, postReply } from "./TicketReplies"
import { ProjectAccessLost, projectClient, projectErrorKey } from "./ProjectService"
import { supervisorTimeline } from "./SupervisorTimeline"
import type { Inspection } from "./SupervisorTickets"
import { test, expect } from "nsh/test"
import { localClaim, validDeadline, validOutputs } from "./ProjectDelivery"
import {
  api, work, owner, approvals, manager, worker, created_at, session, managed, runner,
  snapshot, envelope, binding, overview, scope, row, ticket, request, view, inspection, openAccess, start,
} from "./ProjectParityNetwork"

const run = {
  id: "exec", work_id: "w", state: "running", generation: 0, contract_revision: 1,
  runtime: { session_id: "worker-17", run_id: "a" },
}
for (const [kind, records] of Object.entries({
  confirmed: [run],
  reviewer: [{ ...run, role: "reviewer" }],
  future: [{ ...run, role: "future-role" }],
  legacy: [{ ...run, contract_revision: undefined }],
  replaced: [{ ...run, contract_revision: 2 }],
  other: [{ ...run, work_id: "other" }],
  ambiguous: [run, { ...run, generation: 2 }],
})) {
  test("Supervisor shows the worker only for a unique, current execution · " + kind, async () => {
    const active = { ...ticket, state: "active", active_assignment: "exec" }
    const app = await start({
      ["POST " + work + "search"]: { body: { ...envelope, data: [{ ...row, state: "active" }] } },
      ["POST " + work + "inspect"]: { body: { ...envelope, data: [{
        ...view, ticket: active, sections: ["assignments"], requests: [], assignments: [
          ...records,
          { ...run, id: "prior", runtime: { session_id: "earlier-17", run_id: "earlier" } },
          { ...run, id: "foreign", work_id: "other", runtime: { session_id: "elsewhere", run_id: "b" } },
        ],
      }] } },
    })
    await app.press("id:global")
    await app.waitFor("id:global-diagnostics-w")
    expect(app.count("id:global-execution-w")).toBe(0)
    expect(app.texts().join("").includes("earlier-17")).toBe(false)
    await app.press("id:global-diagnostics-w")
    await app.waitFor("id:global-execution-w")
    const text = app.texts().join("\n")
    const known = ["confirmed", "reviewer", "future"].includes(kind)
    expect(text.split("worker-17").length - 1).toBe(known ? 1 : 0)
    expect(text.includes("Worker 执行会话")).toBe(kind === "confirmed")
    expect(text.includes("工单执行会话")).toBe(known && kind !== "confirmed")
    expect(text.includes("elsewhere")).toBe(false)
    expect(text.includes("其他认领与关联角色")).toBe(true)
    expect(text.includes("earlier-17")).toBe(true)
    expect(text.includes("执行会话信息尚未确认。")).toBe(!known)
  })
}

test("Supervisor stages prioritize current work and keep the board inbox out of ticket details", async () => {
  const cases = [
    { id: "published", state: "accepted" },
    { id: "draft", state: "ready" },
    { id: "running", state: "active" },
    { id: "old", state: "ready", archived: true },
    { id: "needs-input", state: "active" },
    { id: "blocked", state: "blocked" },
    { id: "stopped", state: "cancelled" },
    { id: "delivery", state: "submitted" },
  ]
  const records = cases.map(item => ({
    grants: [],
    view: {
      ...view, ticket: { ...ticket, ...item, contract: { ...ticket.contract, title: "status-" + item.id } },
      requests: item.id === "needs-input" ? [{ ...request, work_id: item.id }] : [],
    },
  })) as Inspection[]
  expect(supervisorTimeline(records, "", "all", "", false).map(group => group.stage)).toEqual([
    "pending", "submitted", "blocked", "waiting", "active", "accepted", "cancelled",
  ])
  expect(supervisorTimeline(records, "", "archived", "", false)[0].items.map(i => i.view.ticket.id)).toEqual(["old"])
  expect(supervisorTimeline(records, "", "pending", "选择主题", false)[0].items[0].view.ticket.id).toBe("needs-input")
  const app = await start({
    [work + "scope"]: { body: { ...scope, overview: { ...scope.overview, data: {
      ...overview, work_count: cases.length, needs_acceptance: 1,
      pending_ingress: { count: 1, oldest: { message_id: "unrelated", proposal_saved: false } },
    } } } },
    ["POST " + work + "search"]: { body: { ...envelope, data: cases.map(item => ({ ...item, kind: "work" })) } },
    ["POST " + work + "inspect"]: r => {
      const item = records.find(entry => entry.view.ticket.id === JSON.parse(r.body!).ids[0])!
      return { body: { ...envelope, data: [item.view] } }
    },
  })
  await app.press("id:global")
  await app.waitFor("id:global-ticket-needs-input")
  expect(app.texts().filter(s => s.startsWith("status-"))[0]).toBe("status-needs-input")
  expect(app.count("id:ingress-preview")).toBe(1)
  expect(app.count("id:global-execution-needs-input")).toBe(0)
  expect(app.texts().join("").includes("整个看板")).toBe(true)
  expect(app.texts().join("").includes("留在队列")).toBe(true)
  await app.type("id:supervisor-work-query", "published")
  await app.waitUntil(() => !app.shows("id:global-ticket-needs-input"))
  await app.press("id:global-focus-published")
  await app.waitFor("id:supervisor-all")
  await app.waitFor("id:global-settled-published")
  expect(app.texts().join("").includes("无需你做决定")).toBe(true)
  expect(app.count("id:ingress-preview")).toBe(0)
  expect(app.count("id:work-answer-r")).toBe(0)
  await app.wait(100)
  await app.keyboard.press("enter")
  await app.waitFor("id:supervisor-work-query")
  expect(app.value("id:supervisor-work-query")).toBe("published")
  expect(app.count("id:global-ticket-needs-input")).toBe(0)
  await app.wait(100)
  await app.keyboard.press("enter")
  await app.waitFor("id:global-settled-published")
  expect(app.requests().some(r => r.url.includes("/ingress/"))).toBe(false)
})

for (const [locale, decision, reason] of [
  ["zh-CN", "等你决定", "待答复"], ["en-US", "Your decision", "Awaiting reply"],
  ["zh-TW", "等你決定", "待答覆"], ["ja-JP", "判断待ち", "回答待ち"],
  ["fr-FR", "À vous de décider", "Réponse attendue"], ["hi-IN", "आपका निर्णय", "जवाब बाकी"],
]) test("Supervisor decision only opens one verified ticket · " + locale, async () => {
  const app = await start({}, locale, 320)
  await app.press("id:decisions")
  await app.waitFor("id:decision-w")
  expect(app.texts().join("").includes(decision + " · " + reason)).toBe(true)
  expect(app.texts().join("").includes(ticket.contract.title)).toBe(true)
  expect(app.texts().join("").includes(request.prompt)).toBe(false)
  const search = app.requests().find(r => r.url === work + "search")!
  expect(JSON.parse(search.body!).filter.include_archived).toBe(false)
  expect(JSON.parse(search.body!).filter.kind).toBe("work")
  expect(JSON.parse(app.requests().find(r => r.url === work + "inspect")!.body!).sections.includes("assignments")).toBe(false)
  await app.press("id:decision-w")
  await app.waitFor("id:work-answer-r")
  expect(app.count("id:supervisor-work-query")).toBe(0)
  expect(app.count("id:supervisor-all")).toBe(1)
  expect(app.requests().filter(r => r.method === "POST" && ![work + "search", work + "inspect"].includes(r.url))).toEqual([])
})

test("Supervisor decision ignores recency of accepted work and disappears on disconnect or changed authority", async () => {
  let authorized = true
  const done = { ...row, id: "done", state: "accepted" }
  const app = await start({
    [work + "scope"]: () => ({ body: { ...scope, mutation_enabled: authorized, overview: {
      ...envelope, data: { ...overview, work_count: 2 },
    } } }),
    ["POST " + work + "search"]: { body: { ...envelope, data: [done, row] } },
    ["POST " + work + "inspect"]: r => ({ body: { ...envelope, data: JSON.parse(r.body!).ids.map((id: string) =>
      id === "done" ? {
        ...view, ticket: { ...ticket, ...done, updated_seq: 4, contract: { ...ticket.contract, title: "Old work" } },
        requests: [],
      } : { ...view, ticket: { ...ticket, updated_seq: 3 } },
    ) } }),
  })
  await app.press("id:decisions")
  await app.waitFor("id:decision-w")
  expect(app.count("id:decision-done")).toBe(0)
  expect(app.texts().join("").includes("Old work")).toBe(false)
  await app.press("id:disconnect")
  expect(app.count("id:decision-w")).toBe(0)
  await app.press("id:disconnect")
  await app.waitFor("id:decision-w")
  authorized = false
  await app.press("id:decision-w")
  await app.waitFor("id:decision-changed")
  expect(app.texts().join("").includes("已提交")).toBe(false)
  expect(app.count("id:decision-w")).toBe(0)
  expect(app.count("id:exit-work")).toBe(0)
})

test("Supervisor decision drops a previous root lifetime even when its ID and creation date match", async () => {
  const app = await start({ [owner]: { body: { session: { ...session, root_mode_birth_token: "e".repeat(64) } } } })
  await app.press("id:decisions")
  await app.waitFor("id:decision-w")
  const inspections = () => app.requests().filter(r => r.url === work + "inspect").length
  const previous = inspections()
  await app.press("id:replace")
  await app.waitUntil(() => app.requests().filter(r => r.url === owner).length > 1)
  await app.wait(120)
  expect(app.count("id:decision-w")).toBe(0)
  expect(inspections()).toBe(previous)
})

test("Supervisor decision distinguishes approval from a question and rechecks its identity on open", async () => {
  let id = "r"
  const action = { kind: "read", target: "folder", data_hash: "hash", risk: "low", permissions: [] }
  const app = await start({
    [work + "scope"]: { body: { ...scope, overview: { ...envelope, data: {
      ...overview, open_approvals: 1, open_questions: 0,
    } } } },
    ["POST " + work + "inspect"]: () => ({ body: { ...envelope, data: [{
      ...view, requests: [{ ...request, id, kind: { kind: "approval", action, fingerprint: id } }],
    }] } }),
  })
  await app.press("id:decisions")
  await app.waitFor("id:decision-w")
  expect(app.texts().join("").includes("等你决定 · 待审批")).toBe(true)
  id = "another"
  await app.press("id:decision-w")
  await app.waitFor("id:decision-changed")
  expect(app.count("id:exit-work")).toBe(0)
})

for (const state of ["accepted", "previous", "pending", "incomplete"]) {
  test("Supervisor accepted result names its ticket and hides execution metadata · " + state, async () => {
    const accepted = { ...ticket, state: "accepted", accepted_submission: "accepted-sub", contract: {
      ...ticket.contract, title: "交付 A · $&（校对）",
    } }
    const result = {
      id: "accepted-sub", assignment_id: "exec", generation: state === "previous" ? 1 : 0,
      work_id: "w", contract_revision: 1, stale: false,
      artifacts: [{ uri: "result.txt", sha256: "b".repeat(64) }], evidence: ["结果证据"],
    }
    const app = await start({
      ["POST " + work + "search"]: { body: {
        ...envelope, truncated: state === "incomplete", data: [{ ...row, state: "accepted" }],
      } },
      ["POST " + work + "inspect"]: { body: { ...envelope, data: [{
        ...view, ticket: accepted, requests: state === "pending" ? [request] : [],
        sections: ["assignments", "submissions", "requests"], submissions: [result], assignments: [run],
      }] } },
    }, "zh-CN", 320)
    await app.press("id:global")
    await app.waitFor("id:global-focus-w")
    await app.press("id:global-focus-w")
    await app.waitFor("text:读取成果 1 · " + accepted.contract.title)
    const text = app.texts().join("\n")
    expect(text.includes("无需你做决定")).toBe(!["pending", "incomplete"].includes(state))
    expect(text.includes("已验收成果")).toBe(state !== "previous")
    expect(text.includes("旧版本成果")).toBe(state === "previous")
    expect(text.includes("结果证据")).toBe(false)
    expect(text.includes("result.txt")).toBe(false)
    expect(text.includes("worker-17")).toBe(false)
    await app.press("id:global-diagnostics-w")
    await app.waitFor("id:global-execution-w")
    expect(app.texts().join("").includes("结果证据")).toBe(true)
    expect(app.requests().some(r => r.url.includes("artifacts/"))).toBe(false)
    if (state === "accepted") {
      await app.press("id:work-offline")
      expect(app.count("id:global-settled-w")).toBe(0)
    }
  })
}

for (const state of ["partial", "stale", "readonly", "no-pending", "mismatch"]) {
  test("Supervisor decision requires a live actionable snapshot · " + state, async () => {
    const app = await start({
      [work + "scope"]: { body: { ...scope,
        health: state === "readonly" ? "read_only" : "writable",
        overview: { ...envelope, data: { ...overview, open_questions: state === "no-pending" ? 0 : 1 } },
      } },
      ["POST " + work + "search"]: { body: { ...envelope, truncated: state === "partial", data: [row] } },
      ["POST " + work + "inspect"]: { body: { ...envelope,
        snapshot: state === "mismatch" ? { ...snapshot, commit: "other" } : snapshot,
        data: [{ ...view, requests: [{ ...request, generation: state === "stale" ? 1 : 0 }] }],
      } },
    })
    await app.press("id:decisions")
    await app.waitUntil(() => app.requests().some(r => r.url === work + "scope"))
    await app.wait(120)
    expect(app.count("id:decision-w")).toBe(0)
    if (state === "readonly" || state === "no-pending")
      expect(app.requests().filter(r => r.method === "POST")).toEqual([])
  })
}

test("an old request or a partial board cannot offer a ticket reference", async () => {
  for (const partial of [true, false]) {
    const app = await start({
      ["POST " + work + "search"]: { body: { ...envelope, truncated: partial, data: [row] } },
      ["POST " + work + "inspect"]: { body: { ...envelope, data: [
        { ...view, ticket: { ...ticket, generation: partial ? 0 : 1 } },
      ] } },
    })
    await app.press("id:global")
    await app.waitFor("id:global-ticket-w")
    expect(app.count("id:work-reference-r")).toBe(0)
    expect(app.count("id:work-answer-r")).toBe(0)
  }
})

test("Supervisor refresh rejects a regressing snapshot before exposing earlier actions", async () => {
  let prior = false
  const app = await start({
    [work + "scope"]: () => ({ body: { ...scope, overview: {
      ...scope.overview, snapshot: prior ? { ...snapshot, seq: 3, commit: "previous" } : snapshot,
    } } }),
  })
  await app.press("id:global")
  await app.waitFor("id:work-answer-r")
  prior = true
  await app.press("id:supervisor-work")
  await app.waitFor("id:supervisor-work-error")
  expect(app.count("id:work-answer-r")).toBe(0)
  expect(app.requests().filter(r => r.url === work + "search").length).toBe(1)
})

for (const lost of [false, true]) {
  test("a revoked reply keeps only its operation marker if delivery is unknown, lost=" + lost, async () => {
    const origin = "http://127.0.0.1:" + (lost ? 19401 : 19402)
    const client = projectClient(origin, () => true)
    const pending = { ...request, kind: { kind: "question" }, status: "open" } as const
    const command = {
      binding, operation_id: "initial", expected_seq: snapshot.seq, expected_epoch: snapshot.authority_epoch,
      target: { request_id: request.id, work_id: request.work_id, assignment_id: null, generation: request.generation,
        contract_revision: request.contract_revision, prompt_revision: request.prompt_revision },
      decision: { kind: "question", answer: "private reply" },
    } as const
    const sent: string[] = []
    client.call = async <T,>(_path: string, _method?: string, body?: unknown) => {
      const id = (body as { operation_id: string }).operation_id
      sent.push(id)
      if (sent.length === 1) throw lost ? new ProjectAccessLost() : Error("forbidden")
      return { operation_id: id, committed_seq: snapshot.seq + 1, principal: "user:owner" } as T
    }
    const result = await postReply(client, origin, pending, command).catch(e => projectErrorKey(e, true))
    expect(result).toBe(lost ? "unconfirmed" : "forbidden")
    const prior = pendingReply(client, origin, scope, pending)
    expect(!!prior).toBe(lost)
    expect(prior?.answer ?? "").toBe("")
    if (lost) {
      const edited = { ...command, decision: { ...command.decision, answer: "different" } }
      expect(await postReply(client, origin, pending, edited).catch(e => e.message)).toBe("conflict")
    }
    await postReply(client, origin, pending, { ...command, operation_id: "new" })
    expect(sent).toEqual(["initial", lost ? "initial" : "new"])
    expect(pendingReply(client, origin, scope, pending)).toBe(undefined)
  })
}

test("an older artifact permission check cannot discard a newer reply receipt", async () => {
  const hash = "a".repeat(64)
  const submission = {
    id: "report", assignment_id: "previous", work_id: "w", generation: 0, contract_revision: 1,
    stale: true, artifacts: [{ uri: "result.txt", sha256: hash }], evidence: [],
  }
  let checkArtifact = false, pending = false
  const app = await start({
    [api + "bootstrap"]: () => {
      if (checkArtifact) {
        checkArtifact = false
        pending = true
        return { status: 403, delay: 2400 }
      }
      return { body: openAccess }
    },
    ["POST " + work + "inspect"]: { body: { ...envelope, data: [{ ...view, submissions: [submission] }] } },
    ["POST " + work + "requests/respond"]: r => ({
      delay: 3000, body: { operation_id: JSON.parse(r.body!).operation_id, committed_seq: 5, principal: "user:owner" },
    }),
  })
  await app.press("id:global")
  await app.waitFor("id:work-answer-r")
  await app.press("id:global-diagnostics-w")
  await app.waitFor("id:artifact-" + hash)
  checkArtifact = true
  await app.press("id:artifact-" + hash)
  await app.waitUntil(() => pending)
  await app.press("id:work-answer-r")
  await app.type("id:work-answer", "浅色")
  await app.press("id:confirm")
  await app.waitFor("id:supervisor-receipt", { timeout: 6500 })
  expect(app.requests().filter(r => r.url === work + "requests/respond").length).toBe(1)
  expect(app.requests().some(r => r.url === work + "artifacts/" + hash)).toBe(false)
})

for (const approve of [false, true])
  test("Supervisor offers only the exact reviewed retry after an unconfirmed reply, approval=" + approve, async () => {
    const pending = approve ? {
      ...request, kind: {
        kind: "approval", fingerprint: "same-operation",
        action: { kind: "write", risk: "high", data_hash: "local", target: "sample.txt", amount: null, permissions: [] },
      },
    } : request
    const sent: string[] = []
    const app = await start({
      ["POST " + work + "inspect"]: { body: { ...envelope, data: [{ ...view, requests: [pending] }] } },
      ["POST " + work + "requests/respond"]: r => {
        sent.push(r.body!)
        const command = JSON.parse(r.body!)
        return { body: { operation_id: !approve && sent.length === 1 ? "unexpected" : command.operation_id,
          principal: approve && sent.length === 1 ? "worker:one" : "user:owner", committed_seq: 5 } }
      },
    })
    await app.press("id:global")
    const first = approve ? "id:work-approve-r" : "id:work-answer-r"
    await app.waitFor(first)
    await app.press(first)
    if (!approve) await app.type("id:work-answer", "reviewed content")
    await app.press("id:confirm")
    await app.waitFor("id:supervisor-work-error")
    await app.press("id:supervisor-work")
    await app.waitFor("id:work-retry-r")
    expect(app.count("id:work-deny-r")).toBe(0)
    expect(app.count("id:work-reference-r")).toBe(0)
    expect(app.count(first)).toBe(0)
    expect(sent.length).toBe(1)
    await app.press("id:work-retry-r")
    if (!approve) {
      await app.waitFor("id:work-retry-answer")
      expect(app.texts()).toContain("reviewed content")
      expect(app.count("id:work-answer")).toBe(0)
    }
    await app.press("id:confirm")
    await app.waitFor("id:supervisor-receipt")
    expect(sent.length).toBe(2)
    expect(sent[1]).toBe(sent[0])
    // The fixture deliberately keeps serving the earlier snapshot after the receipt.
    await app.waitFor("id:supervisor-work-error")
    expect(app.count(first)).toBe(0)
  })

test("a confirmed reply fences stale project and Supervisor views across remounts", async () => {
  let committed = false
  const app = await start({
    ["POST " + work + "requests/respond"]: r => ({
      body: { operation_id: JSON.parse(r.body!).operation_id, principal: "user:owner", committed_seq: 5 },
    }),
    [work + "scope"]: () => ({ body: committed ? { ...scope,
      overview: { ...scope.overview, snapshot: { ...snapshot, seq: 5, commit: "B" }, index_seq: 5 },
    } : scope }),
    ["POST " + work + "search"]: () => ({ body: committed ? { ...envelope, snapshot: { ...snapshot, seq: 5, commit: "B" },
      index_seq: 5, data: [row] } : { ...envelope, data: [row] } }),
    ["POST " + work + "inspect"]: () => ({ body: committed ? { ...envelope, snapshot: { ...snapshot, seq: 5, commit: "B" },
      index_seq: 5, data: [{ ...view, requests: [{ ...request, status: "answered", updated_seq: 5 }] }] } : inspection }),
  })
  await app.press("id:global")
  await app.waitFor("id:work-answer-r")
  await app.press("id:work-answer-r")
  await app.type("id:work-answer", "answer")
  await app.press("id:confirm")
  await app.waitFor("id:supervisor-receipt")
  await app.waitFor("id:supervisor-work-error")
  await app.press("id:exit-work")
  await app.press("id:manager")
  await app.waitFor("id:manager-ticket-w")
  await app.waitUntil(() => app.enabled("id:manager-ticket-w"))
  await app.press("id:manager-ticket-w")
  await app.waitFor("text:已提交，请刷新查看结果。")
  expect(app.count("id:work-answer-r")).toBe(0)
  await app.press("id:exit-work")
  await app.press("id:global")
  await app.waitFor("id:supervisor-work-error")
  expect(app.count("id:work-answer-r")).toBe(0)
  committed = true
  await app.press("id:supervisor-work")
  await app.waitFor("id:global-ticket-w")
  expect(app.count("id:work-answer-r")).toBe(0)
  expect(app.requests().filter(r => r.url === work + "requests/respond").length).toBe(1)
})

test("a changed prompt cannot reopen an unconfirmed approval as a new decision", async () => {
  let changed = false
  const app = await start({
    ["POST " + work + "inspect"]: () => ({ body: { ...envelope, data: [{ ...view, requests: [{
      ...request, kind: { kind: "approval", fingerprint: "action", action: {
        kind: "read", risk: "review", target: changed ? "second" : "first", data_hash: "a", permissions: [],
      } },
    }] }] } }),
    ["POST " + work + "requests/respond"]: { status: 503 },
  })
  await app.press("id:global")
  await app.waitFor("id:work-approve-r")
  await app.press("id:work-approve-r")
  await app.press("id:confirm")
  await app.waitFor("id:supervisor-work-error")
  changed = true
  await app.press("id:supervisor-work")
  await app.waitFor("id:work-uncertain-r")
  for (const control of ["work-retry-r", "work-approve-r", "work-deny-r", "work-reference-r"])
    expect(app.count("id:" + control)).toBe(0)
  expect(app.requests().filter(r => r.url === work + "requests/respond").length).toBe(1)
})

test("losing mutation permission on the last scope read prevents a reply", async () => {
  let authorized = true
  const app = await start({
    [work + "scope"]: () => ({ body: { ...scope, mutation_enabled: authorized } }),
  })
  await app.press("id:global")
  await app.waitFor("id:work-answer-r")
  await app.press("id:work-answer-r")
  await app.type("id:work-answer", "never sent")
  authorized = false
  await app.press("id:confirm")
  await app.waitFor("id:supervisor-work-error")
  expect(app.requests().some(r => r.url === work + "requests/respond")).toBe(false)
  await app.press("id:supervisor-work")
  await app.waitFor("id:global-ticket-w")
  expect(app.count("id:work-answer-r")).toBe(0)
  expect(app.count("id:work-reference-r")).toBe(0)
})

test("Supervisor opens a complete pinned scope and references a pending request", async () => {
  const app = await start()
  await app.press("id:global")
  await app.waitFor("id:global-ticket-w")
  const search = app.requests().find((r) => r.url === work + "search")
  expect(JSON.parse(search!.body!).fixed_commit).toBe("A")
  await app.press("id:work-reference-r")
  await app.waitFor("text:reply w/r")
})
for (const stale of [true, false])
  test("global request verifies the prompt before a single response, stale=" + stale, async () => {
    let reads = 0
    const app = await start({
      ["POST " + work + "inspect"]: () => ({
        body:
          stale && reads++ > 0
            ? { ...envelope, data: [{ ...view, requests: [{ ...request, prompt_revision: 2 }] }] }
            : inspection,
      }),
      ["POST " + work + "requests/respond"]: (r) => {
        const command = JSON.parse(r.body!)
        expect(command.decision).toEqual({ kind: "question", answer: "浅色" })
        expect(command.binding).toEqual(binding)
        expect(command.expected_epoch).toBe(2)
        expect(command.target.prompt_revision).toBe(1)
        return { body: { operation_id: command.operation_id, principal: "user:owner", committed_seq: 5 } }
      },
    })
    await app.press("id:global")
    await app.waitFor("id:work-answer-r")
    await app.press("id:work-answer-r")
    await app.type("id:work-answer", "浅色")
    await app.press("id:confirm")
    await app.waitFor(stale ? "id:supervisor-work-error" : "id:supervisor-receipt")
    expect(app.requests().filter((r) => r.url === work + "requests/respond").length).toBe(stale ? 0 : 1)
  })

const next = { commit: snapshot.commit, query_hash: "all", offset: 100 }
const steps = Array.from({ length: 100 }, (_, i) => ({ id: "step-" + i, kind: "step" }))
const firstPage = {
  ...envelope,
  coverage: "authoritative_scope",
  truncated: true,
  omitted_count: 1,
  next_cursor: next,
  data: steps,
}
const lastPage = { ...envelope, coverage: "authoritative_scope", data: [row] }

test("Supervisor can reply once normal pagination accounts for every ticket in a fixed snapshot", async () => {
  const app = await start({
    [work + "scope"]: { body: { ...scope, overview: { ...scope.overview, data: { ...overview, ticket_count: 101 } } } },
    ["POST " + work + "search"]: (req) => {
      const query = JSON.parse(req.body!)
      expect(query.fixed_commit).toBe(snapshot.commit)
      expect(query.limit).toBe(100)
      if (query.cursor === null) return { body: firstPage }
      expect(query.cursor).toEqual(next)
      return { body: lastPage }
    },
    ["POST " + work + "requests/respond"]: (r) => {
      const command = JSON.parse(r.body!)
      expect(command.target.request_id).toBe(request.id)
      return { body: { operation_id: command.operation_id, principal: "user:owner", committed_seq: 5 } }
    },
  })
  await app.press("id:global")
  await app.waitFor("id:global-ticket-w")
  expect(app.count("id:work-answer-r")).toBe(1)
  await app.press("id:work-answer-r")
  await app.type("id:work-answer", "浅色")
  await app.press("id:confirm")
  await app.waitFor("id:supervisor-receipt")
  expect(app.requests().filter((r) => r.url === work + "requests/respond").length).toBe(1)
})

for (const [reason, change] of [
  ["a missing row", { omitted_count: 2 }],
  ["a lagging index", { index_seq: 3 }],
  ["partial coverage", { coverage: "partial" }],
  ["an inconsistent cursor", { truncated: false }],
] as const)
  test("a complete final page cannot hide " + reason + " on a previous page", async () => {
    const app = await start({
      ["POST " + work + "search"]: (r) => ({
        body: JSON.parse(r.body!).cursor ? lastPage : { ...firstPage, ...change },
      }),
    })
    await app.press("id:global")
    await app.waitFor("id:global-ticket-w")
    expect(app.count("id:work-answer-r")).toBe(0)
    expect(app.requests().filter((r) => r.url === work + "search").length).toBe(2)
  })

test("a missing ticket in the pinned overview prevents answers even without truncation", async () => {
  const app = await start({
    [work + "scope"]: { body: { ...scope, overview: { ...scope.overview, data: { ...overview, ticket_count: 2 } } } },
  })
  await app.press("id:global")
  await app.waitFor("id:global-ticket-w")
  expect(app.count("id:work-answer-r")).toBe(0)
})

test("a search cursor that skips a row stops pagination before any inspection", async () => {
  const app = await start({
    ["POST " + work + "search"]: { body: { ...firstPage, next_cursor: { ...next, offset: 101 } } },
  })
  await app.press("id:global")
  await app.waitFor("id:supervisor-work-error")
  expect(app.requests().filter((r) => r.url === work + "search").length).toBe(1)
  expect(app.requests().filter((r) => r.url === work + "inspect").length).toBe(0)
})

test("incomplete search coverage is clearly shown and cannot authorize replies", async () => {
  const app = await start({
    ["POST " + work + "search"]: { body: { ...envelope, truncated: true, omitted_count: 1, data: [row] } },
  })
  await app.press("id:global")
  await app.waitFor("id:global-ticket-w")
  expect(app.count("id:work-answer-r")).toBe(0)
})
test("a different scope in an inspection never reaches the global board", async () => {
  const app = await start({
    ["POST " + work + "inspect"]: {
      body: {
        ...envelope,
        data: [{ ...view, ticket: { ...ticket, scope_id: "another" } }],
      },
    },
  })
  await app.press("id:global")
  await app.waitFor("id:supervisor-work-error")
  expect(app.count("id:global-ticket-w")).toBe(0)
})
for (const saved of [true, false])
  test("ingress cannot dismiss a saved proposal, saved=" + saved, async () => {
    const message = { message_id: "m1", proposal_saved: saved }
    const app = await start({
      [work + "scope"]: {
        body: {
          ...scope,
          overview: { ...envelope, data: { ...overview, pending_ingress: { count: 1, oldest: message } } },
        },
      },
      [work + "ingress/m1"]: { body: { ...message, text: "原始消息" } },
      ["POST " + work + "ingress/m1/dismiss"]: (r) => {
        expect(JSON.parse(r.body!)).toEqual({ binding })
        return { body: { message_id: "m1" } }
      },
    })
    await app.press("id:global")
    await app.waitFor("id:ingress-preview")
    await app.press("id:ingress-preview")
    await app.waitFor("text:原始消息")
    if (!saved) {
      await app.press("id:ingress-dismiss")
      await app.press("id:confirm")
      await app.waitFor("text:已忽略此消息")
    } else expect(app.count("id:ingress-dismiss")).toBe(0)
    expect(app.requests().filter((r) => r.url.endsWith("/dismiss")).length).toBe(saved ? 0 : 1)
  })
test("manager opens the exact project work item from the inspector", async () => {
  const app = await start()
  await app.press("id:manager")
  await app.waitFor("id:manager-ticket-w")
  await app.waitUntil(() => app.enabled("id:manager-ticket-w"))
  await app.press("id:manager-ticket-w")
  await app.waitFor("id:work-answer-r")
  expect(app.requests().some((r) => r.url === work + "search")).toBe(false)
})
for (const stale of [true, false])
  test("manager revalidates worker project before selecting it, stale=" + stale, async () => {
    const app = await start({ [worker]: { body: { session: stale ? { ...runner, project_id: "foreign" } : runner } } })
    await app.press("id:manager")
    await app.waitFor("id:manager-worker-one")
    await app.press("id:manager-worker-one")
    if (stale)
      await app.waitUntil(() => app.requests().some((r) => r.url === worker) && app.enabled("id:manager-worker-one"))
    await app.waitFor(stale ? "text:session manager" : "text:session one")
  })
const permission = {
  has_pending_question: true,
  interaction_kind: "permission",
  tool_call_id: "call",
  question: "Approve?",
  options: [],
  allow_custom: false,
  permission_request: {
    request_id: "call",
    session_id: "one",
    request_generation: "g",
    policy_revision: 7,
    tool_name: "read",
    permission_type: "read",
    operation_summary: "读取文本",
    resource: "a.txt",
    allowed_decisions: ["allow_once", "deny_once", "allow_session"],
    suggested_matchers: [{ kind: "exact_resource", id: "exact_resource" }],
  },
}

for (const stale of [false, true])
  test("central approval checks the target lifetime and exact receipt, stale=" + stale, async () => {
    const decision = {
      request_id: "call",
      request_generation: "g",
      expected_policy_revision: 7,
      decision: "allow_session",
      matcher_id: "exact_resource",
    }
    let reads = 0
    const card = { session_id: "one", title: "审批会话", created_at, pending: permission }
    const app = await start({
      [approvals]: { body: { approvals: [card, card] } },
      [worker]: () => ({
        body: { session: stale && reads++ > 0 ? { ...runner, created_at: "2026-02-02T01:00:00Z" } : runner },
      }),
      [api + "respond/one/pending"]: { body: permission },
      ["POST " + worker + "/permission-decisions"]: {
        body: {
          success: true,
          replayed: false,
          receipt: { session_id: "one", decision },
          resume: { success: true, auto_resume_status: "started" },
          auto_resume_status: "started",
        },
      },
    })
    await app.press("id:approvals")
    await app.waitFor("id:inbox-one-allow_session")
    expect(app.count("id:inbox-one-allow_session")).toBe(1)
    await app.press("id:inbox-one-allow_session")
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
    await app.press("id:confirm")
    await app.waitFor(stale ? "id:inbox-error" : "text:审批会话 · 本会话允许此资源 · 已确认")
    const attempts = app.requests().filter((r) => r.method === "POST")
    expect(attempts.length).toBe(stale ? 0 : 1)
    if (!stale) expect(JSON.parse(attempts[0].body!)).toEqual(decision)
  })

for (const stale of [false, true])
  test("Supervisor permission changes bind the confirmed inheritance scope, stale=" + stale, async () => {
    let hits = 0,
      changed = false
    const app = await start({
      [owner]: () => ({
        headers: { etag: changed ? '"6"' : '"5"' },
        body: {
          session: {
            ...session,
            permission_mode: changed ? "auto" : "default",
            supervisor_dispatch_inherits_permission_mode: !(stale && hits++ > 0),
          },
        },
      }),
      ["PATCH " + owner]: (r) => {
        expect(JSON.parse(r.body!)).toEqual({ permission_mode: "auto", expected_supervisor_dispatch_inheritance: true })
        changed = true
        return { headers: { etag: '"6"' }, body: { session: { ...session, permission_mode: "auto" } } }
      },
    })
    await app.press("id:permission")
    await app.waitFor(stale ? "text:reply blocked" : "text:reply changed")
    expect(app.requests().filter((r) => r.method === "PATCH").length).toBe(stale ? 0 : 1)
  })
for (const stale of [true, false])
  test("project Dream rejects a replaced session and coalesces clicks, stale=" + stale, async () => {
    const app = await start({
      [manager]: { body: { session: stale ? { ...managed, created_at: "2026-02-01T00:00:00Z" } : managed } },
      ["POST " + manager + "/project-dream/run"]: {
        body: { success: true, session_id: "manager", project_id: "p1", dream_generated: true },
      },
    })
    await app.press("id:dream")
    await app.waitFor("text:reply done")
    expect(app.requests().filter((r) => r.method === "POST").length).toBe(stale ? 0 : 1)
  })
test("delivery rejects unsafe checkout paths, duplicate outputs, unknown offsets, remote offers", () => {
  expect(validOutputs(["docs/summary.md", "result.json"])).toBe(true)
  for (const files of [["../report"], ["a", "A"], ["src/.git/config"], ["a//file"], ["a\\b"], ["a:b"], [""]])
    expect(validOutputs(files)).toBe(false)
  for (const date of ["2026-02-29T12:00:00Z", "2026-01-01T00:00:00-00:00", "2026-01-01"])
    expect(validDeadline(date)).toBe(false)
  expect(validDeadline("2028-02-29T12:00:00+08:00")).toBe(true)
  for (const url of ["https://host", "http://localhost@host", "http://127.0.0.1/path", "http://127.0.0.1.attacker"])
    expect(localClaim(url)).toBe(null)
})

for (const stale of [false, true])
  test("token limits protect the revision and verify the committed limits, stale=" + stale, async () => {
    const empty = {
      binding,
      observed: snapshot,
      configured: false,
      quotas_enforced: false,
      budget_revision: 0,
      current_configuration: null,
      accounting: null,
    }
    const limits = { work_tokens: { w: 1000 }, utc_day_tokens: 2500, total_tokens: 4500 }
    const config = { revision: 1, committed_seq: 5, limits }
    const saved = {
      ...empty,
      observed: { ...snapshot, seq: 5, commit: "B" },
      configured: true,
      quotas_enforced: true,
      budget_revision: 1,
      current_configuration: config,
      accounting: {
        total_charged: 1,
        daily_charged: 1,
        accounting_utc_day: null,
        accounting_halted: false,
        work_charged: { w: 1 },
        reservations: { total: 0, pending_usage: 0, unknown_usage: 0, known_usage: 0, over_cap_usage: 0 },
      },
    }
    let changed = false,
      reads = 0
    const app = await start({
      [work + "token-budget"]: () => ({ body: changed || (stale && reads++ > 0) ? saved : empty }),
      ["PUT " + work + "token-budget"]: (r) => {
        expect(JSON.parse(r.body!)).toEqual({ binding, authority_epoch: 2, expected_revision: 0, limits })
        changed = true
        return { body: config }
      },
    })
    await app.press("id:global")
    await app.waitFor("id:supervisor-budget")
    await app.press("id:supervisor-budget")
    await app.waitFor("id:budget-day")
    await app.type("id:budget-day", "2500")
    await app.type("id:budget-total", "4500")
    await app.type("id:budget-work-w", "1000")
    await app.press("id:budget-save")
    expect(app.requests().some((r) => r.method === "PUT")).toBe(false)
    await app.press("id:confirm")
    await app.waitFor(stale ? "id:supervisor-work-error" : "text:已核对令牌预算 · 版本 1")
    expect(app.requests().filter((r) => r.method === "PUT").length).toBe(stale ? 0 : 1)
    expect(app.requests().filter((r) => r.method === "GET" && r.url === work + "token-budget").length).toBe(
      stale ? 2 : 3,
    )
  })
for (const scenario of ["settled", "started", "ambiguous", "another-owner"])
  test("global submission checks owner grants, stopped assignment and effects · " + scenario, async () => {
    const settled = scenario === "settled"
    const current = { ...ticket, state: "submitted", current_submission: "sub" }
    const grant = {
      target_kind: "ticket",
      target_id: "w",
      allowed: true,
      display: "验收",
      responsible: scenario === "another-owner" ? "agent" : "user",
      reason: scenario === "ambiguous" ? "" : null,
      revision: 2,
      action: "accept",
    }
    const delivery = {
      ...view,
      ticket: current,
      requests: [],
      sections: ["controls", "submissions"],
      controls: {
        accept_requires_stopped_assignment: true,
        submission_id: "sub",
        assignment_id: "a",
        process_stopped: true,
      },
      submissions: [
        {
          id: "sub",
          assignment_id: "a",
          work_id: "w",
          generation: 0,
          contract_revision: 1,
          stale: false,
          artifacts: [{ uri: "result.txt", sha256: "a".repeat(64) }],
          evidence: ["构建完成"],
          effects: {
            build: { state: scenario !== "started" ? "succeeded" : "started" },
          },
        },
      ],
    }
    const app = await start({
      [work + "scope"]: { body: { ...scope, overview: { ...envelope, data: {
        ...overview, open_questions: 0, needs_acceptance: 1,
      } } } },
      ["POST " + work + "search"]: { body: { ...envelope, data: [{ ...row, state: "submitted" }] } },
      ["POST " + work + "inspect"]: { body: { ...envelope, data: [delivery], scoped_actions_v2: { w: [grant] } } },
      ["POST " + work + "update"]: (r) => {
        const body = JSON.parse(r.body!)
        expect(body.operations[0].submission_id).toBe("sub")
        expect(body.operations[0].op).toBe("accept")
        return { body: { operation_id: body.operation_id, committed_seq: 5, principal: "user:owner" } }
      },
      [work + "artifacts/" + "a".repeat(64)]: { body: "invalid" },
    })
    await app.press(settled ? "id:decisions" : "id:global")
    if (settled) {
      await app.waitFor("id:decision-w")
      expect(app.texts().join("").includes("等你决定 · 待验收")).toBe(true)
      expect(JSON.parse(app.requests().find(r => r.url === work + "search")!.body!).filter.state).toBe("submitted")
      await app.press("id:decision-w")
    }
    await app.waitFor("id:global-ticket-w")
    if (settled) {
      await app.press("id:global-accept-w")
      await app.press("id:confirm")
      await app.waitFor("id:supervisor-receipt")
      await app.waitFor("id:supervisor-work-error")
      await app.press("id:exit-work")
      const reads = () => app.requests().filter(r => r.url === work + "scope").length
      const before = reads()
      await app.press("id:decisions")
      await app.waitUntil(() => reads() > before)
      await app.wait(120)
      expect(app.count("id:decision-w")).toBe(0)
    } else {
      expect(app.count("id:global-accept-w")).toBe(0)
      await app.press("id:artifact-" + "a".repeat(64))
      await app.waitFor("text:未能保存交付物，请检查主机权限、文件摘要和保存位置。")
    }
    expect(app.requests().filter((r) => r.url === work + "update").length).toBe(settled ? 1 : 0)
  })

test("approval receipts are cleared if owner access is lost on refresh", async () => {
  let authorized = true
  const card = {
    session_id: "one",
    created_at,
    title: "待审批",
    pending: permission,
    supervisor_handoff_at: created_at,
  }
  const app = await start({
    [api + "bootstrap"]: () => ({
      body: {
        schema_version: 1,
        server: { product: "bamboo" },
        api: { canonical_base_path: "/api/v1" },
        auth: {
          password_enabled: false,
          device_auth_enabled: false,
          policy: "open",
          request_state: authorized ? "local_bypass" : "denied",
        },
      },
    }),
    [approvals]: { body: { approvals: [card] } },
    [api + "respond/one/pending"]: { body: permission },
    ["POST " + worker + "/permission-decisions"]: (r) => ({
      body: {
        success: true,
        replayed: false,
        receipt: { session_id: "one", decision: JSON.parse(r.body!) },
        resume: { success: true, auto_resume_status: "started" },
        auto_resume_status: "started",
      },
    }),
  })
  await app.press("id:approvals")
  await app.waitFor("id:inbox-one-deny_once")
  await app.press("id:inbox-one-deny_once")
  await app.press("id:confirm")
  await app.waitFor("id:inbox-receipt-one")
  await app.waitUntil(() => app.enabled("id:inbox-refresh"))
  authorized = false
  await app.press("id:inbox-refresh")
  await app.waitFor("id:inbox-error")
  expect(app.count("id:inbox-receipt-one")).toBe(0)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})
test("an approval receipt with a mismatched policy revision is not replayed", async () => {
  const card = { session_id: "one", created_at, title: "审批", pending: permission }
  const app = await start({
    [approvals]: { body: { approvals: [card] } },
    [api + "respond/one/pending"]: { body: permission },
    ["POST " + worker + "/permission-decisions"]: (r) => ({
      body: {
        success: true,
        replayed: false,
        receipt: { session_id: "one", decision: { ...JSON.parse(r.body!), expected_policy_revision: 77 } },
        resume: { success: true, auto_resume_status: "started" },
        auto_resume_status: "started",
      },
    }),
  })
  await app.press("id:approvals")
  await app.waitFor("id:inbox-one-allow_once")
  await app.press("id:inbox-one-allow_once")
  await app.press("id:confirm")
  await app.waitFor("id:inbox-error")
  expect(app.count("id:inbox-receipt-one")).toBe(0)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})
