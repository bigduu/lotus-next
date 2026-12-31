import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"

import { apiClient } from "@services/api"
import { metricsService, type SessionMetrics } from "@services/metrics"
import { actorSnapshotTree } from "@services/chat/actorSnapshot"
import { projectTeam } from "@services/chat/teamOverview"
import { actorSnapshotFixture } from "@/test/fixtures/actorSnapshot"
import { TeamOverview } from "./TeamOverview"

vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  return { ChartColumn: Icon, ChevronDown: Icon, RefreshCw: Icon }
})

afterEach(() => { vi.restoreAllMocks() })

const tree = (root = "root", children = 2) => actorSnapshotTree(actorSnapshotFixture(root, children))
const cost = (session_id: string, total_tokens: number) => ({ session_id, total_token_usage: { total_tokens } })

it("never counts a server's excess metrics beyond the requested 256 recent sessions", () => {
  const usage = Array.from({ length: 255 }, (_, i) => cost("other-" + i, 1000))
  const team = projectTeam(tree(), { contributions: [] }, [...usage, cost("root", 0), cost("actor-0", 999)])
  expect(team.covered).toBe(1)
  expect(team.total).toBe(0)
  expect(team.members[1].tokens).toBeNull()
})

it("counts only confirmed members, preserves zero, and rejects duplicate or malformed values", () => {
  const data = projectTeam(tree("root", 5), { contributions: [
    { session_id: "foreign", counts: { claim: 9 } },
    { session_id: "root", counts: { finding: 1, private: 51 }, state: "retired" },
    { session_id: "actor-0", counts: { evidence: 3 } },
    { session_id: "actor-0", counts: { evidence: 4 } },
    { session_id: "actor-1", counts: { evidence: -1 } },
  ] }, [cost("root", 120), cost("actor-0", 0), cost("foreign", 123456), cost("actor-1", 20),
    cost("actor-1", 20), cost("actor-2", 3.5), cost("actor-3", -1), cost("actor-4", Infinity)])
  expect(data.total).toBe(120)
  expect(data.covered).toBe(2)
  expect(data.members.map(row => row.tokens)).toEqual([120, 0, null, null, null, null])
  expect(data.members[0].contribution).toEqual({ counts: { finding: 1 }, state: "retired" })
  expect(data.members[1].contribution).toBeNull()
  expect(data.members[2].contribution).toBeNull()
  expect(data.members[3].contribution).toEqual({ counts: {} })
  expect(projectTeam(tree(), null, []).total).toBeNull()
  expect(projectTeam(tree(), null, [cost("root", 0)]).total).toBe(0)
  expect(projectTeam(tree(), null, [cost("root", Number.MAX_SAFE_INTEGER), cost("actor-0", 1)]).total).toBeNull()
})

it("labels open offers and renders a measured zero without a misleading share", async () => {
  vi.spyOn(apiClient, "getOnce").mockResolvedValue({
    contributions: [{ session_id: "actor-0", counts: { offer: 2, claim: 1 } }],
  })
  vi.spyOn(metricsService, "getSessions").mockResolvedValue([cost("actor-0", 0)] as SessionMetrics[])
  const topology = tree()
  const host = document.createElement("div")
  document.body.append(host)
  const dispose = render(() => <TeamOverview topology={topology} onSelect={vi.fn()} />, host)
  try {
    flush()
    host.querySelector("button")!.click()
    await vi.waitFor(() => {
      flush()
      expect(host.textContent).toContain("待认领 2 · 认领 1")
      expect(host.textContent).toContain("0 tokens")
      expect(host.querySelector('li div[aria-hidden="true"]')).toBeNull()
      expect(host.textContent).not.toContain("0 tokens0")
    })
  } finally { dispose(); host.remove() }
})

it("reads only while open, isolates late completions and remains usable without the board", async () => {
  let resolve!: (data: unknown) => void
  const pending = new Promise(r => { resolve = r })
  const board = vi.spyOn(apiClient, "getOnce").mockReturnValueOnce(pending).mockRejectedValueOnce(new Error("404"))
    .mockResolvedValue({ contributions: [{ session_id: "actor-0", state: "waiting", counts: { evidence: 5 } }] })
  const metrics = vi.spyOn(metricsService, "getSessions")
    .mockResolvedValueOnce([cost("root", 400)] as SessionMetrics[])
    .mockResolvedValueOnce([cost("other", 500)] as SessionMetrics[]).mockRejectedValue(new Error("missing"))
  const [topology, setTree] = createSignal(tree())
  const select = vi.fn()
  const host = document.createElement("div")
  document.body.append(host)
  const dispose = render(() => <TeamOverview topology={topology()} onSelect={select} />, host)
  try {
    flush()
    expect(board).not.toHaveBeenCalled()
    expect(metrics).not.toHaveBeenCalled()
    const toggle = host.querySelector("button")!
    toggle.click()
    flush()
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(board.mock.calls[0][0]).toBe("subagents/team/root")
    setTree(tree("other"))
    flush()
    expect(board.mock.calls[0][1]?.signal?.aborted).toBe(true)
    resolve({ contributions: [{ session_id: "actor-0", counts: { evidence: 202 } }] })
    await vi.waitFor(() => {
      flush()
      expect(host.textContent).toContain("500 tokens")
      expect(host.textContent).toContain("已统计 1/3")
      expect(host.textContent).toContain("看板贡献暂无数据")
      expect(host.textContent).not.toContain("202")
    })
    host.querySelector<HTMLButtonElement>("button[aria-label]")!.click()
    flush()
    await vi.waitFor(() => {
      flush()
      expect(host.textContent).toContain("等待团队唤醒")
      expect(host.textContent).toContain("验证证据 5")
      expect(host.textContent).toContain("用量暂无数据")
      expect(host.textContent).not.toContain("500 tokens")
    })
    host.querySelector("li button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    expect(select).toHaveBeenCalledWith("actor-0")
    setTree(tree("other", 1))
    flush()
    expect(host.textContent).not.toContain("actor-1")
    expect(metrics.mock.calls[2][1]?.aborted).toBe(true)
    toggle.click()
    flush()
    expect(metrics.mock.calls[3][1]?.aborted).toBe(true)
    expect(host.querySelector("ul")).toBeNull()
  } finally { dispose(); host.remove() }
})

it("keeps an expanded report mounted and pauses requests across a snapshot gap", () => {
  const [gap, setGap] = createSignal(false)
  const board = vi.spyOn(apiClient, "getOnce").mockResolvedValue({ contributions: [] })
  vi.spyOn(metricsService, "getSessions").mockResolvedValue([])
  const topology = tree()
  const host = document.createElement("div")
  document.body.append(host)
  const dispose = render(() => <TeamOverview topology={topology} unconfirmed={gap()} onSelect={vi.fn()} />, host)
  try {
    flush()
    const toggle = host.querySelector("button")!
    toggle.click()
    flush()
    setGap(true)
    flush()
    expect(host.querySelector("button")).toBe(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(board).toHaveBeenCalledTimes(1)
    expect(board.mock.calls[0][1]?.signal?.aborted).toBe(true)
    setGap(false)
    flush()
    expect(board).toHaveBeenCalledTimes(2)
    expect(board.mock.calls[1][1]?.signal?.aborted).toBe(false)
  } finally { dispose(); host.remove() }
})
