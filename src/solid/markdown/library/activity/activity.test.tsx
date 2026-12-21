import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { mapHistoryMessagesToUi } from "@shared/store/appStore/slices/chatSessionSlice/messageMapping"
import type { Message } from "@shared/types/chatMessages"
import { englishMarkdownText as text } from "../../text"
import { buildLiveItems } from "../../../chat/history/historyProjection"
import { createUiText } from "../../../shell/uiText"
import { parseAnswerLayout } from "../../answerLayout"
import { TaskSource } from "../../taskSource"
import { LibraryAnswer } from "../LibraryAnswer"
import { LiveSource, ReplySource } from "../bindings"
import { ActivityView, type ActivityProps } from "./index"
import { turnCommands, turnActivity } from "./evidence"
import { testRuns } from "./reports"

const at = "2026-12-01T00:00:00Z"
function pair(cmd = "npm test", output = "Tests  4 passed (4)", exit_code = 0, extra = {}): Message[] {
  return mapHistoryMessagesToUi("test", [
    { role: "assistant", id: "ask", content: "", created_at: at, tool_calls: [
      { id: "call", type: "function", function: { name: "exec_command", arguments: JSON.stringify({ cmd }) } },
    ] },
    { role: "tool", id: "reply", tool_call_id: "call", tool_success: true, created_at: at,
      content: JSON.stringify({ status: "completed", output, exit_code, ...extra }) },
  ])
}

it("rejects hidden, ambiguous and mismatched results, and never pairs IDs across activities", () => {
  const [call, result] = pair()
  const hidden = pair()
  if (hidden[1].role !== "assistant" || hidden[1].type !== "tool_result") throw new Error("Missing result")
  hidden[1].result.display_preference = "Hidden"
  const mismatch = pair()
  Object.assign(mismatch[1], { toolName: "browser" })
  expect(turnCommands([hidden, mismatch, [call, call, result], [call, result, result], [result, call]])).toEqual([])
  expect(turnCommands([[call], [result]])).toMatchObject([{ state: "pending", output: "" }])
  expect(turnCommands([pair(), pair("git diff", "diff --git")])).toMatchObject([
    { command: "npm test", state: "completed", exitCode: 0 },
    { command: "git diff", output: "diff --git", truncated: false },
  ])
})

it("bounds render work and does not turn partial or running output into a test verdict", () => {
  const data = turnActivity(Array.from({ length: 130 }, () => pair()))
  expect(data.limited).toBe(true)
  expect(data.events).toHaveLength(128)
  const huge = "Tests 5 passed\n" + "x".repeat(80_000)
  const commands = turnCommands([pair("npm test", huge), pair("npm test", "Tests 3 passed", 0, { output_omitted_bytes: 1 }),
    pair("npm test", "Tests 2 passed", 0, { status: "running" })])
  expect(commands[0].output.length).toBeLessThan(huge.length)
  expect(testRuns(commands).map(run => run.counts)).toEqual([undefined, undefined, undefined])
})

it("requires a runner command and separates reported counts from command exits", () => {
  const commands = turnCommands([
    pair("echo sample"), pair("npm test && echo success"), pair("npm run test:run", "Tests  2 failed | 4 passed (6)", 1),
    pair("cargo test", "test result: ok. 9 passed; 0 failed; 1 ignored;\ntest result: ok. 2 passed; 0 failed; 0 ignored;"),
    pair("python -m pytest", "=== 3 failed, 7 passed in 0.02s ===", 1), pair("node --test", "# pass 18\n# fail 0"),
    pair("node --test", "ℹ pass 3\nℹ fail 0\nℹ skipped 1"),
    pair("npx playwright test", "  2 failed\n  4 passed (3.4s)", 1), pair("npm test", "No summary", 0),
  ])
  expect(testRuns(commands).map(run => run.counts)).toEqual([
    { passed: 4, failed: 2 }, { passed: 11, failed: 0, skipped: 1 }, { failed: 3, passed: 7 },
    { passed: 18, failed: 0 }, { passed: 3, failed: 0, skipped: 1 }, { passed: 4, failed: 2 }, undefined,
  ])
})

const cleanup: (() => void)[] = []
afterEach(() => { for (const dispose of cleanup.splice(0)) dispose() })

function mount(block: ActivityProps["block"], initial: Message[][], extra: Partial<ActivityProps> = {}) {
  const host = document.body.appendChild(document.createElement("div"))
  const [sources, setSources] = createSignal(initial)
  const stop = render(() => <ActivityView {...extra} block={block} sources={sources()} text={text} />, host)
  cleanup.push(() => { stop(); host.remove() })
  flush()
  return { host, update(next: Message[][]) { setSources(next); flush() } }
}

it("keeps report detail inert, filters failures and drafts a request only after a click", () => {
  const draft = vi.fn()
  const { host } = mount({ type: "testReport", source: "turn.testResults" },
    [pair(), pair("npx vitest", "Tests 1 failed\n<img src=x>", 1)], { onDraft: draft, onStop: vi.fn() })
  expect(host.querySelectorAll(".lv-command")).toHaveLength(2)
  expect(host.querySelector("img")).toBeNull()
  expect(host.textContent).toContain("Passed 4")
  host.querySelector<HTMLInputElement>("[type=checkbox]")!.click()
  flush()
  expect(host.querySelectorAll(".lv-command")).toHaveLength(1)
  expect(host.textContent).toContain("Failed 1")
  expect(draft).not.toHaveBeenCalled()
  host.querySelector("button")!.click()
  expect(draft).toHaveBeenCalledWith(expect.stringContaining("npx vitest"))
})

it("reads live output and offers stop only for the session binding", () => {
  const [call] = pair()
  if (call.role !== "assistant" || call.type !== "tool_call") throw new Error("Missing call")
  call.toolCalls[0].streamingOutput = "streaming"
  const stop = vi.fn()
  const view = mount({ type: "terminal", source: "session.commands" }, [[call]], { onStop: stop })
  expect(view.host.textContent).toContain("streaming")
  view.host.querySelector("button")!.click()
  expect(stop).toHaveBeenCalledOnce()
  view.update([pair()])
  expect(view.host.textContent).toContain("Exit 0")
  expect(view.host.textContent).not.toContain("streaming")
  const past = mount({ type: "terminal", source: "turn.commands" }, [pair()], { onStop: stop })
  expect(past.host.querySelector("button")).toBeNull()
})

it("uses live history status even when streaming stdout resembles a final Bamboo envelope", () => {
  const output = JSON.stringify({ status: "completed", output: "Tests 4 passed", exit_code: 0 })
  const items = buildLiveItems([{ kind: "tools", calls: [{
    toolCallId: "call", toolName: "exec_command", args: { cmd: "npm test" }, output, status: "running",
  }] }], null, null, true, null, createUiText())
  const part = items[0]?.kind === "process" ? items[0].parts[0] : null
  if (part?.kind !== "tools") throw new Error("Missing live tool activity")
  const { host } = mount({ type: "terminal", source: "session.commands" }, [part.items],
    { runningCallIds: [part.runningCallIds] })
  expect(host.querySelector("pre")?.textContent).toBe(output)
  expect(host.querySelector("[data-outcome=running]")).toBeTruthy()
  expect(host.textContent).not.toContain("Exit 0")
})

it("shows only reported metrics and filters the timeline by tool name", () => {
  const source = [pair(), pair("npm test", "Failed", 1)]
  const summary = mount({ type: "dashboard", source: "turn.usage" }, source, { totalTokens: 453, durationMs: 1350 })
  expect(summary.host.textContent).toContain("453")
  expect(summary.host.textContent).toContain((1.35).toLocaleString() + " s")
  const empty = mount({ type: "dashboard", source: "turn.usage" }, [])
  expect(empty.host.textContent).toContain(text("activity_no_data"))
  const timeline = mount({ type: "timeline", source: "turn.events" }, source)
  expect(timeline.host.querySelectorAll("time")).toHaveLength(2)
  const input = timeline.host.querySelector<HTMLInputElement>("[type=search]")!
  input.value = "other"
  input.dispatchEvent(new Event("input", { bubbles: true }))
  flush()
  expect(timeline.host.textContent).toContain(text("activity_no_matches"))
})

it("routes saved commands, live output and actions to independent host bindings in one answer", () => {
  const source = JSON.stringify({ version: 3, blocks: [
    { type: "terminal", source: "turn.commands" }, { type: "terminal", source: "session.commands" },
    { type: "testReport", source: "turn.testResults" }, { type: "dashboard", source: "turn.usage" },
  ] })
  const answer = parseAnswerLayout(source)
  if (answer?.version !== 3) throw new Error("Expected a library answer")
  const host = document.body.appendChild(document.createElement("div"))
  const onDraft = vi.fn()
  const onStop = vi.fn()
  const dispose = render(() =>
    <TaskSource value={{ items: () => undefined, onDraft }}>
      <ReplySource value={() => ({ sources: [pair()], totalTokens: 975 })}>
        <LiveSource value={() => ({ sources: [pair("cargo test", "live data")], runningCallIds: [new Set(["call"])], onStop })}>
          <LibraryAnswer blocks={answer.blocks} text={text} source={source} />
        </LiveSource>
      </ReplySource>
    </TaskSource>, host)
  cleanup.push(() => { dispose(); host.remove() })
  flush()
  const panel = (source: string) => host.querySelector('[data-ui-source="' + source + '"]')!
  expect(panel("turn.commands").textContent).toContain("npm test")
  expect(panel("turn.testResults").textContent).toContain("Passed 4")
  expect(panel("turn.usage").textContent).toContain("975")
  expect(panel("session.commands").textContent).toContain("live data")
  expect(panel("session.commands").textContent).not.toContain("npm test")
  panel("turn.commands").querySelector("button")!.click()
  expect(onDraft).toHaveBeenCalledWith(expect.stringContaining("npm test"))
  expect(onStop).not.toHaveBeenCalled()
  panel("session.commands").querySelector("button")!.click()
  expect(onStop).toHaveBeenCalledOnce()
})

it("joins only passive same-command completion receipts and never repeats offset reads", () => {
  const first = pair("npm test", "Tests ", 0, { session_id: "job", command_id: 7, status: "running" })
  const poll = (command_id: number, args = {}) => mapHistoryMessagesToUi("test", [
    { role: "assistant", id: "poll", content: "", created_at: at, tool_calls: [
      { id: "wait", type: "function", function: { name: "write_stdin", arguments: JSON.stringify({ session_id: "job", ...args }) } },
    ] },
    { role: "tool", id: "end", tool_call_id: "wait", tool_success: true, created_at: at,
      content: JSON.stringify({ command_id, status: "completed", output: "4 passed (4)", exit_code: 0 }) },
  ])
  const commands = turnCommands([first, poll(7, { output_offset: 0 }), poll(7)])
  expect(commands).toMatchObject([{ command: "npm test", output: "Tests 4 passed (4)", state: "completed" }])
  expect(testRuns(commands)[0].counts).toEqual({ passed: 4 })
  for (const unsafe of [poll(8), poll(7, { chars: "enter" }), poll(7, { session_id: "other" })]) {
    expect(turnCommands([first, unsafe])).toMatchObject([{ state: "running" }])
  }
  expect(turnCommands([first, first, poll(7)]).map(c => c.state)).toEqual(["running", "running"])
})
