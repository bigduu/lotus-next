import { render } from "@solidjs/web"
import { flush } from "solid-js"
import { expect, it, vi } from "vitest"
import { sideChatClient } from "@services/chat/sideChat"
import { SideChatPane } from "./SideChatPane"

vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  return { ArrowUpRight: Icon, MessageSquarePlus: Icon, RotateCcw: Icon, Square: Icon, X: Icon }
})
vi.mock("../../markdown/AssistantMarkdown", () => ({ AssistantMarkdown: (p: { children: string }) => p.children }))

it("only announces an applied quote and clears old success when the main draft changed", async () => {
  vi.spyOn(sideChatClient, "subscribe").mockReturnValue(() => {})
  vi.spyOn(sideChatClient, "read").mockResolvedValue({
    source_generation: "original",
    side_chat: {
      id: "side", model: { provider: "local", model: "test" }, preview: "",
      turns: [{ id: "reply", status: "completed", answer: "private answer", message: "question", quote: null }],
    },
  })
  const apply = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false)
  const host = document.body.appendChild(document.createElement("div"))
  const dispose = render(() => <SideChatPane sourceId="main" scope="side-quote" active
    onQuoteToMain={apply} onConsumeIntent={vi.fn()} onRevealSource={vi.fn()} onConsumeFocusRequest={vi.fn()} />, host)
  try {
    await vi.waitFor(() => {
      flush()
      expect(host.querySelector("[data-side-chat-answer]")).not.toBeNull()
    })
    const button = host.querySelector<HTMLButtonElement>("[data-side-chat-answer] + button")!
    button.click()
    flush()
    expect(apply).toHaveBeenCalledWith("private answer")
    expect(host.querySelector("form [role=status]")).not.toBeNull()
    const selection = document.getSelection()!
    const text = host.querySelector("[data-side-chat-answer]")!.firstChild!
    selection.setBaseAndExtent(text, 0, text, 7)
    button.click()
    flush()
    expect(apply).toHaveBeenLastCalledWith("private")
    expect(host.querySelector("form [role=status]")).toBeNull()
    expect(host.querySelector("form [role=alert]")).not.toBeNull()
  } finally {
    document.getSelection()?.removeAllRanges()
    dispose()
    host.remove()
  }
})
