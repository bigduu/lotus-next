import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { expectComposerText } from "./support/composer.js"

const sessionId = "bamboo-default-supervisor"
const createdAt = "2026-11-15T12:00:00Z"
const paragraph = "**阶段报告** 已整理，下一步核查输入与输出。\n\n- 记录已复核，状态正常。\n- 详见 `summary` 清单。\n\n"

async function openReport(page: Page) {
  const messages: unknown[] = []
  const children = Array.from({ length: 80 }, (_, index) => {
    const id = `writer-${index}`
    const call = `call-${index}`
    messages.push(
      { id: `user-${index}`, role: "user", content: `整理第 ${index} 项`, created_at: createdAt },
      { id: `request-${index}`, role: "assistant", content: "", created_at: createdAt,
        tool_calls: [{ id: call, function: { name: "sub_agent", arguments: JSON.stringify({ action: "create", title: id }) } }] },
      { id: `result-${index}`, role: "tool", tool_call_id: call, tool_success: true, created_at: createdAt,
        content: JSON.stringify({ child_session_id: id }) },
      { id: `answer-${index}`, role: "assistant", content: `第 ${index} 项已整理。`, created_at: createdAt },
    )
    return { id, title: id, kind: "child", parent_session_id: sessionId, root_session_id: sessionId, spawn_depth: 1,
      created_at: createdAt, updated_at: createdAt, is_running: false, last_run_status: "completed", message_count: 2 }
  })
  messages.push({ id: "question", role: "user", content: "汇总实测记录。", created_at: createdAt })
  const steps = Array.from({ length: 7 }, (_, i) => ({
    id: `step-${i}`, description: `检查 ${i}`, status: i < 3 ? "completed" : i === 3 ? "in_progress" : "pending",
  }))
  const tickets = ["A", "B", "C"].map(id => ({ id, kind: "work", state: "accepted" }))
  const snapshot = { seq: 10, authority_epoch: 1, commit: "fixture-10" }
  const overview = { snapshot, index_seq: 10, coverage: "authoritative_scope", truncated: false,
    omitted_count: 0, next_cursor: null, data: { ticket_count: 3, work_count: 3, states: { accepted: 3 },
      open_questions: 0, open_approvals: 0, needs_acceptance: 0 } }
  const session = {
    id: sessionId, title: "实测记录", session_version: 2, subagent_count: children.length,
    kind: "root", root_session_id: sessionId, spawn_depth: 0, created_at: createdAt, updated_at: createdAt,
    model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
    root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
    is_running: true, last_run_status: "running", message_count: messages.length,
  }
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, sessionId)
  await installArtifactRuntime(page, standaloneScenario, messages, { sessionId })
  await page.route("**/api/v1/sessions?*", route => {
    const sessions = new URL(route.request().url()).searchParams.get("kind") === "child" ? children : [session]
    return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
  })
  await page.route(`**/api/v1/sessions/${sessionId}`, route => route.fulfill({ json: { session } }))
  await page.route(`**/api/v1/task/${sessionId}`, route => route.fulfill({ json: {
    session_id: sessionId, title: "整理报告", items: steps, version: 1, progress: { completed: 3, total: 7, percentage: 43 },
  } }))
  await page.route("**/api/v1/tickets/scope", route => route.fulfill({ json: {
    available: true, readable: true, availability: { kind: "ready", reason_code: "scope_ready" },
    binding: { scope_id: "scope", supervisor_session_id: sessionId, binding_revision: 1 },
    overview, capabilities: { ticket_scope_v1: true },
  } }))
  await page.route("**/api/v1/tickets/search", route => route.fulfill({ json: { ...overview, data: tickets } }))
  await page.route("**/api/v1/tickets/inspect", route => route.fulfill({ json: { ...overview,
    data: tickets.map(ticket => ({ ticket: { ...ticket, generation: 1, record_revision: 2, contract_revision: 1,
      accepted_submission: `submission-${ticket.id}` }, assignments: [], requests: [], submissions: [] })) } }))
  await page.route("**/api/v1/runs/active", route => route.fulfill({ json: {
    sessions: [{ session_id: sessionId, is_running: true, status: "running" }],
  } }))
  const channel = `agent.${sessionId}`
  let subscribed: WebSocketRoute | undefined
  let sequence = 0
  await page.routeWebSocket(/.*/, socket => {
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw))
      if (frame.type === "hello") socket.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") socket.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && frame.ch === channel) subscribed = socket
    })
  })
  const emit = (content: string) => subscribed!.send(JSON.stringify({
    ch: channel, seq: ++sequence, event: { type: "token", content },
  }))
  await page.goto(standaloneScenario.entryUrl)
  const composer = page.getByRole("textbox", { name: "消息", exact: true })
  await expect(composer).toBeEditable()
  await expect.poll(() => Boolean(subscribed)).toBe(true)
  const start = "实测记录开始。\n\n"
  emit(start + paragraph.repeat(140))
  const live = page.locator(".assistant-streamdown").filter({ hasText: start.trim() })
  await expect(live.locator("strong")).toHaveCount(140)
  await composer.focus()
  return { composer, live, emit }
}

// Pair fresh browser contexts. Reverse the trial order on alternating repeats.
for (const second of [false, true]) {
  test(`drafting during a long Supervisor report, trial ${second ? 2 : 1}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop-chromium" && info.project.name !== "desktop-webkit")
    const growing = second !== (info.repeatEachIndex % 2 === 1)
    const { composer, live, emit } = await openReport(page)
    const text = Array.from({ length: 96 }, (_, i) => String.fromCharCode(97 + i % 15)).join("")
    let offset = 0
    const timer = growing ? setInterval(() => {
      emit(paragraph.slice(offset, offset + 3))
      offset = (offset + 3) % paragraph.length
    }, 40) : undefined
    try {
      await page.waitForTimeout(450)
      // The timer after rAF approximates the next paint opportunity. Measure
      // from each browser event, independent of Playwright scheduling delays.
      const probe = await composer.evaluateHandle(editor => {
        const samples = { keydown: [] as number[], beforeinput: [] as number[], compositionend: [] as number[],
          gaps: [] as number[], missed: 0 }
        let last = performance.now()
        const tick = () => {
          const now = performance.now()
          samples.gaps.push(now - last)
          last = now
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
        for (const type of ["keydown", "beforeinput", "compositionend"] as const) {
          let count = 0
          editor.addEventListener(type, event => {
            const expected = ++count
            const start = event.timeStamp
            requestAnimationFrame(() => {
              if (type === "keydown" && (editor.textContent?.length ?? 0) < expected) samples.missed++
              setTimeout(() => samples[type].push(performance.now() - start), 0)
            })
          })
        }
        return samples
      })
      for (const letter of text) {
        const start = Date.now()
        await page.keyboard.press(letter)
        await page.waitForTimeout(Math.max(0, 53 - (Date.now() - start)))
      }
      await expectComposerText(composer, text)
      await expect(composer).toBeFocused()
      const caret = await composer.evaluate(editor => {
        const selection = editor.ownerDocument.getSelection()!
        return selection.isCollapsed && selection.anchorOffset === editor.textContent?.length
      })
      expect(caret).toBe(true)
      for (const letter of "中文输入测试") {
        await composer.dispatchEvent("compositionstart", { data: letter })
        await page.keyboard.insertText(letter)
        await composer.dispatchEvent("compositionend", { data: letter })
        await page.waitForTimeout(53)
      }
      await expectComposerText(composer, text + "中文输入测试")
      await expect(composer).toBeFocused()
      if (growing) await expect.poll(() => live.locator("strong").count()).toBeGreaterThan(140)
      await expect.poll(() => probe.evaluate(p => p.compositionend.length)).toBe(6)
      const samples = await probe.jsonValue()
      expect(samples.keydown).toHaveLength(text.length)
      expect(samples.missed).toBe(0)
      await info.attach("draft-latency", {
        body: JSON.stringify({ growing, samples }), contentType: "application/json",
      })
    } finally {
      clearInterval(timer)
    }
    if (growing) {
      const area = page.locator("[data-message-list-content]").locator("..")
      // Drain the last coalesced token and establish the pinned position before
      // a reader scrolls away. Aim at the pane margin, outside inline controls.
      emit("\n\n实测记录结束。")
      await expect(live).toContainText("实测记录结束。")
      const bottomGap = () => area.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
      await expect.poll(bottomGap).toBeLessThanOrEqual(2)
      await area.hover({ position: { x: 24, y: 80 } })
      await page.mouse.wheel(0, -320)
      await expect.poll(bottomGap).toBeGreaterThan(100)
      await expect(page.getByRole("button", { name: "滚动到底部", exact: true })).toBeVisible()
      const paused = await area.evaluate(el => el.scrollTop)
      emit("\n\n下一段。")
      emit("已按顺序完成。")
      await expect(live).toContainText("下一段。已按顺序完成。")
      expect(await area.evaluate(el => el.scrollTop)).toBeCloseTo(paused, 0)
      await expectComposerText(composer, text + "中文输入测试")
      await info.attach("report-draft", { body: await composer.screenshot({ caret: "initial" }), contentType: "image/png" })
    }
  })
}
