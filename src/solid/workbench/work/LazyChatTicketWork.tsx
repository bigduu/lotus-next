import { createEffect, createMemo, createSignal } from "solid-js"
import { createRetryableImport } from "@/runtime/createRetryableImport"
import type { createChatTicketWork } from "./ChatTicketWork"

const workUrl = "./ChatTicketWork.tsx"
const loadWork = createRetryableImport<typeof import("./ChatTicketWork")>(
  () => import("./ChatTicketWork"),
  attempt => import(/* @vite-ignore */ `${workUrl}?chat-work-retry=${attempt}`),
)

export function createLazyChatTicketWork(options: Parameters<typeof createChatTicketWork>[0], load = loadWork) {
  const [module, setModule] = createSignal<typeof import("./ChatTicketWork")>()
  const [attempt, setAttempt] = createSignal(0)
  const session = createMemo(() => options.ownerAccess() ? options.sessionId() : null)
  const request = createMemo(() => !module() && session() ? { id: session(), attempt: attempt() } : null)
  const [failure, setFailure] = createSignal<ReturnType<typeof request>>()

  createEffect(request, visit => {
    if (!visit) return
    let live = true
    void load().then(loaded => {
      if (live) setModule(loaded)
    }, () => {
      if (live) setFailure(visit)
    })
    return () => { live = false }
  })

  // Cache code only. Solid disposes the controller, its subscriptions and any
  // in-flight read when the session stops needing Work. While a download is
  // pending or failed, the composer must keep the protected route closed.
  const current = createMemo(() => session() ? module()?.createChatTicketWork(options) : undefined)
  return {
    current,
    negotiated: () => !session() || current()?.controller.negotiated === true,
    failed: () => !!failure() && failure() === request(),
    retry: () => setAttempt(n => n + 1),
  }
}
