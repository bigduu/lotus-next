import { describe, expect, it } from "vitest"
import { pairing } from "./dubhive"

describe("Dubhive remote pairing", () => {
  const site = "https://team.example.org"
  const server = "https://device.example.org:8443"
  const code = "aB_-".repeat(6)
  const pin = "a6".repeat(32)
  const command = `./dubhive connect --server ${server} --code=${code} --pin ${pin}`

  it("separates the team site from the pinned device transport", () => {
    expect(pairing(" Test ", site + "/", command)).toEqual({ op: "add", name: "Test", web: site, server, code, pin })
  })
  it.each([server, "http://team.example.org", site + "/login", "https://user:pass@team.example.org", site + "?x=1"])(
    "rejects unsafe team addresses %s", web => expect(() => pairing("Test", web, command)).toThrow(),
  )
  it.each([command + " && echo", command.slice(0, -1), command.replace("https:", "http:"), command + " --workspace /"])(
    "rejects incomplete or extended commands", input => expect(() => pairing("Test", site, input)).toThrow(),
  )
})
