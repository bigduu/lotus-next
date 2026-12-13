import { expect, it, vi } from "vitest"
import { loadWorktreeMergeStates, mergeStateFor } from "./worktreeMergeState"

const get = vi.hoisted(() => vi.fn())
vi.mock("@services/api", () => ({ apiClient: { get } }))

it("keeps the verdict with its Project even if another inventory contains the same path", async () => {
  get.mockResolvedValueOnce({ repositories: [{ base_ref: "origin/dev", worktrees: [
    { path: "/repo/", state: "primary", reason: "main_checkout" },
    { path: "/work", state: "primary", reason: "base_tip" },
  ] }] }).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({
    repositories: [{ base_ref: "main", worktrees: [{ path: "/work/", state: "in_progress" }] }],
  })
  const states = await loadWorktreeMergeStates(["one", "one", "offline", "two"])
  expect(get).toHaveBeenCalledTimes(3)
  expect(mergeStateFor(states, "one", "/repo")?.reason).toBe("main_checkout")
  expect(mergeStateFor(states, "one", "/work/")).toEqual({ state: "primary", reason: "base_tip", baseRef: "origin/dev" })
  expect(mergeStateFor(states, "two", "/work")).toMatchObject({ state: "in_progress", baseRef: "main" })
  expect(mergeStateFor(states, "offline", "/work")).toBeUndefined()
  expect(mergeStateFor(states, undefined, "/repo")).toBeUndefined()
  expect(mergeStateFor(states, "one", "/missing")).toBeUndefined()
})

it("does not infer main checkout from an absent or unrecognized reason", async () => {
  get.mockResolvedValueOnce({ repositories: [{ worktrees: [
    { path: "/legacy", state: "primary" },
    { path: "/new", state: "primary", reason: "future" },
    { path: "/unknown", state: "future", reason: "main_checkout" },
  ] }] })
  const states = await loadWorktreeMergeStates(["one"])
  expect(mergeStateFor(states, "one", "/legacy")).toEqual({ state: "primary" })
  expect(mergeStateFor(states, "one", "/new")).toEqual({ state: "primary" })
  expect(mergeStateFor(states, "one", "/unknown")).toEqual({ state: "unknown" })
})
