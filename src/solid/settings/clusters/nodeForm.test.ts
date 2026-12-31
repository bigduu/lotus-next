import { expect, test } from "vitest"
import type { FabricNode } from "@services/config/SettingsService"
import { buildNodeRequest, nodeForm } from "./nodeForm"

test("node edits round-trip existing TLS roots without exposing them to the form", () => {
  const node: FabricNode = {
    id: "a", label: "Lab A", enabled: true, trust_level: "trusted", placement: { type: "local" },
    deploy: { default_role: "build", tls_ca_cert: "/fixture/NeverReveal.pem" },
  }
  const form = nodeForm(node)
  expect(JSON.stringify(form)).not.toContain("NeverReveal")
  const updated = buildNodeRequest({ ...form, label: "Renamed" }, node, 7)
  expect(updated.deploy?.tls_ca_cert).toBe(node.deploy.tls_ca_cert)
  expect(buildNodeRequest(nodeForm(), undefined, 7).deploy?.tls_ca_cert).toBeUndefined()
})
