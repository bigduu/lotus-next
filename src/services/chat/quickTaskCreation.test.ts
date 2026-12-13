import { afterEach, expect, it, vi } from "vitest"
import { apiClient } from "../api"
import { ApiError } from "../api/errors"
import { agentClient, type SessionSummary } from "./AgentService"
import { CreationRejected, freezeQuickTask, resolveQuickTask, suggestCategory } from "./quickTaskCreation"

const project = "test/project"
const request = { project_id: project, message: "📦".repeat(2100), model: "configured", workspace_path: "/work" }
const automatic = { kind: "automatic" } as const
const fixed = { kind: "fixed", category: "*" } as const
const root = { kind: "root", id: "created", root_session_id: "created", project_id: project, category: "*" } as SessionSummary
const selection = { project_id: project, category: "*", outcome: "selected" }

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each(["uncertain", "unavailable", "timeout"])("accepts the Host's %s fallback", async (outcome) => {
  vi.spyOn(apiClient, "postOnce").mockResolvedValue({ project_id: project, category: null, outcome })
  expect(await suggestCategory(project, request.message)).toBeNull()
})

it("bounds the suggestion, aborts and ignores a late response without changing the task", async () => {
  vi.useFakeTimers()
  let finish!: (value: typeof selection) => void
  const send = vi.spyOn(apiClient, "postOnce").mockReturnValue(new Promise((resolve) => { finish = resolve }))
  const pending = freezeQuickTask(request, automatic, "draft")
  await vi.advanceTimersByTimeAsync(1900)
  const attempt = await pending
  expect(send).toHaveBeenCalledExactlyOnceWith("projects/test%2Fproject/session-category-suggestion",
    { task_text: "📦".repeat(2000) }, expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) }))
  finish(selection)
  await Promise.resolve()
  expect(attempt.payload).toMatchObject({ category: null, project_id: project })
  expect(request.message).toBe("📦".repeat(2100))
})

it("refuses to classify on behalf of a missing project or to silently downgrade an invalid fixed choice", async () => {
  const send = vi.spyOn(apiClient, "postOnce")
  await expect(freezeQuickTask({ ...request, project_id: undefined }, automatic, "")).rejects.toThrow(CreationRejected)
  await expect(freezeQuickTask(request, { kind: "fixed", category: "bad\n" }, "")).rejects.toThrow(CreationRejected)
  expect((await freezeQuickTask(request, { kind: "fixed", category: null }, "")).payload.category).toBeNull()
  expect(send).not.toHaveBeenCalled()
})

it("propagates authorization, project and malformed response errors", async () => {
  const error = new ApiError("Access denied", 403, "Forbidden")
  vi.spyOn(apiClient, "postOnce").mockRejectedValueOnce(error)
    .mockResolvedValueOnce({ ...selection, project_id: "elsewhere" })
    .mockResolvedValueOnce({ ...selection, category: null })
  await expect(suggestCategory(project, "text")).rejects.toBe(error)
  await expect(suggestCategory(project, "text")).rejects.toThrow()
  await expect(suggestCategory(project, "text")).rejects.toThrow()
})

it("uses one suggestion and one immutable creation identity across an inconclusive status and explicit retry", async () => {
  const suggest = vi.spyOn(apiClient, "postOnce").mockResolvedValue(selection)
  const create = vi.spyOn(agentClient, "createSession").mockRejectedValueOnce(new Error("timeout")).mockResolvedValue({ session: root })
  const read = vi.spyOn(apiClient, "getOnce").mockResolvedValueOnce({ status: "pending" }).mockResolvedValueOnce({ status: "unknown" })
  const attempt = await freezeQuickTask(request, automatic, "exact")
  await expect(resolveQuickTask(attempt)).rejects.toThrow()
  expect(create).toHaveBeenCalledTimes(1)
  await expect(resolveQuickTask(attempt)).resolves.toBe(root)
  expect(read).toHaveBeenCalledWith("session-create-operations/" + attempt.key, { cache: "no-store" })
  expect(create.mock.calls).toEqual([[attempt.payload, attempt.key], [attempt.payload, attempt.key]])
  expect(attempt.payload).toMatchObject({ category: "*", project_id: project, workspace_path: "/work", title_generated: false })
  expect(attempt.key).not.toBe(attempt.messageKey)
  expect(suggest).toHaveBeenCalledTimes(1)
})

it("does not reuse expired receipts or send into a moved Root", async () => {
  const attempt = await freezeQuickTask(request, fixed, "exact")
  const create = vi.spyOn(agentClient, "createSession").mockRejectedValue(new Error("timeout"))
  vi.spyOn(apiClient, "getOnce").mockResolvedValueOnce({ status: "succeeded", session: { ...root, category: null } })
    .mockResolvedValueOnce({ status: "expired" }).mockResolvedValueOnce({ status: "unknown" })
    .mockResolvedValueOnce({ status: "failed" })
  await expect(resolveQuickTask(attempt)).rejects.toThrow()
  await expect(resolveQuickTask(attempt)).rejects.toThrow()
  attempt.createdAt -= 24 * 60 * 60 * 1000
  await expect(resolveQuickTask(attempt)).rejects.toThrow()
  await expect(resolveQuickTask(attempt)).rejects.toThrow(CreationRejected)
  expect(create).toHaveBeenCalledTimes(1)
})
