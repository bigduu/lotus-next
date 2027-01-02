import { describe, expect, it } from "vitest"
import { configuredDubhiveTeam } from "./browserRuntime"

describe("Dubhive entry", () => {
  it("uses a configured Hub origin without Bamboo credentials", () => {
    expect(configuredDubhiveTeam("https://hub.example:4317")).toBe("https://hub.example:4317")
  })

  it("leaves pairing empty by default", () => {
    expect(configuredDubhiveTeam("")).toBe("")
  })

  it.each(["not-a-url", "javascript:alert(1)", "https://user:secret@hub.example", "https://hub.example/api/v1", "https://hub.example/?token=test", "https://hub.example/#auth"])(
    "rejects an invalid team origin %s",
    address => expect(configuredDubhiveTeam(address)).toBe(""),
  )
})
