import { describe, expect, it } from "vitest"
import { appendSideAnswer, sideChatQuestionFits, sideChatQuote } from "./sideChatProtocol"

describe("side chat draft exchange", () => {
  it("quotes commands, blank lines and every line break without rewriting the draft", () => {
    expect(appendSideAnswer("  unchanged \n", "a\r\n\n/goal x\r/loop y")).toBe(
      "  unchanged \n\n\n> a\n> \n> /goal x\n> /loop y",
    )
    expect(appendSideAnswer("", "🎋\n")).toBe("> 🎋\n> ")
  })
  it("places the question and selected main text on the same UTF-8 boundary", () => {
    const value = "山".repeat(1365)
    expect(sideChatQuestionFits(value + "x")).toBe(true)
    expect(sideChatQuestionFits(value + "🌻")).toBe(false)
    expect(sideChatQuote("id", "  " + value + "🌻")).toEqual({ message_id: "id", text: value })
  })
})
