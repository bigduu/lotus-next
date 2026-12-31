import { afterEach, describe, expect, it, vi } from "vitest"
import { apiClient } from "@services/api"
import { settingsService } from "./SettingsService"
import { canRunNode, nodeActionPath, nodeReceipt } from "./nodeAction"

const id = "selected"
const running = { id, revision: 11, state: { status: "running", worker_id: "worker-1" } }
afterEach(() => vi.restoreAllMocks())

describe("cluster node actions on Web and Native", () => {
  it("distinguishes a confirmed test from a deployment and an explicit echo", async () => {
    const send = vi.spyOn(apiClient, "postOnce")
      .mockResolvedValueOnce({ id, revision: 10, ok: true, preflight: "ok" })
      .mockResolvedValue(running)
    await settingsService.nodeAction(id, "test", 10)
    await settingsService.nodeAction(id, "echo", 10)
    await settingsService.nodeAction(id, "deploy", 10)
    expect(send.mock.calls.map(([path]) => path)).toEqual([
      "/bamboo/settings/nodes/selected/test?expected_revision=10",
      "/bamboo/settings/nodes/selected/deploy?expected_revision=10&echo=true",
      "/bamboo/settings/nodes/selected/deploy?expected_revision=10",
    ])
    for (const [, body, options] of send.mock.calls) {
      expect(body).toEqual({})
      expect(options).toEqual({ logicalTimeoutMs: 120_000 })
    }
  })

  it("rejects a wrong target, old revision, missing worker or lost acknowledgement without retrying", async () => {
    const send = vi.spyOn(apiClient, "postOnce")
    for (const response of [{ ...running, id: "other" }, { ...running, revision: 9 }, { ...running, state: { status: "running" } }]) {
      send.mockResolvedValueOnce(response)
      await expect(settingsService.nodeAction(id, "echo", 10)).rejects.toThrow("Unconfirmed")
    }
    send.mockRejectedValueOnce(new Error("Lost reply"))
    await expect(settingsService.nodeAction(id, "stop", 10)).rejects.toThrow("Lost reply")
    expect(send).toHaveBeenCalledTimes(4)
  })

  it("only accepts a successful connection test against the exact revision", () => {
    const response = { id, revision: 10, ok: true, preflight: "ok" }
    expect(nodeReceipt(response, id, "test", 10)).toEqual({ revision: 10 })
    for (const fields of [{ revision: 11 }, { ok: false }, { preflight: null }])
      expect(nodeReceipt({ ...response, ...fields }, id, "test", 10)).toBeUndefined()
    expect(nodeReceipt(running, id, "stop", 10)).toBeUndefined()
    expect(nodeReceipt({ ...running, state: { status: "stopped" } }, id, "stop", 10)).toEqual({ revision: 11 })
  })

  it("never replaces a running or disconnected worker to check it", () => {
    for (const action of ["echo", "deploy"] as const) {
      expect(canRunNode({ enabled: false }, action)).toBe(false)
      for (const state of [running.state, { status: "unreachable" }, { status: "deploying" },
        { status: "failed", worker_id: "pending" }, { status: "failed", remote_pid: 123 }])
        expect(canRunNode({ enabled: true, state }, action)).toBe(false)
      for (const status of ["failed", "stopped", "not_deployed"])
        expect(canRunNode({ enabled: true, state: { status } }, action)).toBe(true)
    }
  })

  it("validates the selected node and revision before building a single endpoint", () => {
    for (const bad of ["", ".", "..", "other/path", "other\\path"]) expect(() => nodeActionPath(bad, "test", 2)).toThrow()
    for (const bad of [NaN, -1, 0.1]) expect(() => nodeActionPath(id, "echo", bad)).toThrow()
  })
})
