import { createEffect, createSignal, onSettled } from "solid-js"
import { appStore } from "@shared/store/appStore/state"
import type { ChatItem, Message } from "@shared/types/chatMessages"
import type { ToastNotice } from "./Toasts"
import { createUiText } from "./uiText"

type Format = "markdown" | "pdf"
type ExportState = {
  current: () => boolean
  format: "Markdown" | "PDF"
  notice?: ToastNotice
}

/** Keep export feedback local to the originating view, independent of other chat notices. */
export function createConversationExport() {
  const text = createUiText()
  const [state, setState] = createSignal<ExportState | null>(null)
  // Solid batches signal writes. Lock immediately, even for two selections in one turn.
  let active: { controller: AbortController; current: () => boolean } | undefined
  let noticeId = 0
  function dismiss() {
    active?.controller.abort()
    active = undefined
    setState(null)
  }
  createEffect(() => state()?.current() === false, (stale) => { if (stale) dismiss() })
  onSettled(() => () => active?.controller.abort())

  async function start(kind: Format, session: Pick<ChatItem, "id" | "title" | "historyWindow">, messages: readonly Message[], current: () => boolean) {
    if (active?.current()) return
    dismiss()
    if (!messages.length || !current()) return
    const controller = new AbortController()
    const format = kind === "pdf" ? "PDF" : "Markdown"
    const title = session.title || "chat"
    const valid = () => !controller.signal.aborted && current()
    active = { controller, current }
    setState({ format, current })
    let notice: ToastNotice | undefined
    try {
      const window = session.historyWindow
      if (window?.invalidated) throw new Error(text("conversation_export_failed"))
      const earlier = window?.beforeMessageId
        ? await appStore.getState().readHistoryPrefix(session.id, window, valid, controller.signal)
        : []
      if (!valid()) return
      const { downloadMarkdown, downloadPdf } = await import("../chat/export/index")
      if (!valid()) return
      const complete = [...earlier, ...messages]
      const file = kind === "pdf"
        ? await downloadPdf(complete, title, valid, controller.signal)
        : downloadMarkdown(complete, title)
      if (file) notice = { id: ++noticeId, kind: "info", message: text("conversation_export_started", { format, file }) }
    } catch {
      notice = { id: ++noticeId, kind: "error", message: text("conversation_export_failed") }
    } finally {
      if (active?.controller === controller) {
        active = undefined
        setState(notice && valid() ? { format, current, notice } : null)
      }
    }
  }
  return { state, busy: () => Boolean(state() && !state()?.notice), start, dismiss }
}
