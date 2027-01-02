import { describe, expect, it } from "vitest"
import { dubhiveUrl } from "./browserRuntime"

describe("Dubhive entry", () => {
  it("uses a configured Hub origin without Bamboo credentials", () => {
    expect(dubhiveUrl("https://hub.example:4317")).toBe("https://hub.example:4317/")
  })

  it("keeps a default local board on the Lotus hostname for same-site login", () => {
    expect(location.hostname).toBe("localhost")
    expect(dubhiveUrl("")).toBe("http://localhost:4317/")
  })

  it.each(["not-a-url", "javascript:alert(1)", "https://user:secret@hub.example", "https://hub.example/api/v1", "https://hub.example/?token=test", "https://hub.example/#auth"])(
    "uses the local Hub for an invalid public origin %s",
    address => expect(dubhiveUrl(address)).toBe("http://127.0.0.1:4317/"),
  )
})
