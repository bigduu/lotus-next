import { describe, expect, it } from "vitest"
import { invitationAddress, readDiscovery, readPairing, validCluster, validLabel } from "./pairingSnapshot"

const address = "192.168.1.4"
const endpoint = "bamboo://join/192.168.1.4:9132"
const link = endpoint + "#" + "b".repeat(64)
const pending = [{ id: "request-1", label: "我的 Mac mini", mode: "acceptEdits" }]
const snapshot = {
  revision: "host-v1",
  addresses: [address],
  host: { address, cluster: "my-macs", roles: ["swarm-01"], members: [{ ...pending[0], online: true }] },
  invitation: { link, expires_at: "2026-12-01T18:45:42Z", fingerprint: "a".repeat(16), advertised: false, pending },
  worker: { phase: "confirm", mode: "acceptEdits", code: "004321", cluster: "my-macs", model: null },
}

describe("pairing boundary", () => {
  it("accepts the Host's Unicode alphabetic labels in pending requests", () => {
    const request = { ...pending[0], label: "मिनी" }
    expect(validLabel(request.label)).toBe(true)
    const invitation = { ...snapshot.invitation, pending: [request] }
    expect(readPairing({ ...snapshot, invitation })?.invitation?.pending[0].label).toBe(request.label)
  })

  it("accepts a local worker and host together and projects only the owner fields", () => {
    const status = readPairing({ ...snapshot, secret: "hidden", worker: { ...snapshot.worker, extra: "hidden" } })
    expect(status?.host?.members[0]?.label).toBe("我的 Mac mini")
    expect(status?.worker?.code).toBe("004321")
    expect(status?.invitation?.link).toBe(link)
    expect(JSON.stringify(status)).not.toContain("hidden")
    expect(readPairing({ revision: "a", addresses: [], host: null, worker: null, invitation: null })).toBeDefined()
  })

  it("does not offer actions on unsupported or malformed status", () => {
    for (const invalid of [
      {}, { ...snapshot, revision: null }, { ...snapshot, addresses: [link] },
      { ...snapshot, host: null }, { ...snapshot, host: { ...snapshot.host, members: pending } },
      { ...snapshot, invitation: { ...snapshot.invitation, link: endpoint } },
      { ...snapshot, invitation: { ...snapshot.invitation, pending: [{ ...pending[0], mode: "unknown" }] } },
      { ...snapshot, worker: { ...snapshot.worker, code: "4321" } },
    ]) expect(readPairing(invalid)).toBeUndefined()
  })

  it("never treats an advertised endpoint as a trusted link or accepts a token from discovery", () => {
    expect(invitationAddress(link)).toBe("192.168.1.4:9132")
    for (const invalid of [endpoint, endpoint + "#ef", link + " ", link.replace("9132", "65536"), link.replace("192", "256")]) {
      expect(invitationAddress(invalid)).toBeUndefined()
    }
    const host = { address: "192.168.1.4:9132", link: endpoint }
    expect(readDiscovery({ hosts: [host, { ...host, link }, { ...host, address: "192.168.1.5:9132" }, host] })).toEqual([host])
  })

  it("keeps device labels and cluster names within Bamboo limits", () => {
    expect(validLabel("我的 Mac mini")).toBe(true)
    expect(validLabel("机".repeat(49))).toBe(false)
    expect(validLabel("  ")).toBe(false)
    expect(validLabel("not/valid")).toBe(false)
    expect(validCluster("my-macs")).toBe(true)
    expect(validCluster("_pool")).toBe(false)
    expect(validCluster("a".repeat(65))).toBe(false)
  })
})
