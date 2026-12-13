import type { Message } from "@shared/types/chatMessages"
import { buildMarkdown } from "@/lib/exportMarkdown"

/** Load the renderer only on request. Let the caller report failures for both formats. */
export async function downloadPdf(messages: readonly Message[], title: string, current: () => boolean, signal: AbortSignal) {
  const { renderConversationPdf } = await import("./renderPdf")
  if (!current()) return
  return renderConversationPdf(buildMarkdown(messages, title), title, current, signal)
}
