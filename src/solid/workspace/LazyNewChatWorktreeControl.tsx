import { createSignal, Errored, lazy, Loading, Show } from "solid-js"
import type { ComponentProps } from "@solidjs/web"
import { importWithLocalPreloadRecovery } from "@/runtime/preloadErrorPolicy"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import type { NewChatWorktreeControl } from "./NewChatWorktreeControl"

// Browsers cache a failed module request by URL for the current document.
const loadRetry = () => import("./NewChatWorktreeControl.tsx?worktree-retry")
let loadControl = () => import("./NewChatWorktreeControl")

export function LazyNewChatWorktreeControl(props: ComponentProps<typeof NewChatWorktreeControl>) {
  const text = createUiText()
  const [attempt, setAttempt] = createSignal(1)
  const retry = () => {
    loadControl = loadRetry
    setAttempt(current => current + 1)
  }
  return <Show when={attempt()} keyed>{(_attempt) => {
    const Control = lazy(() => importWithLocalPreloadRecovery(loadControl), { export: "NewChatWorktreeControl" })
    return <Errored fallback={() => <div class="flex flex-wrap items-center gap-2 px-2 text-xs">
      <p role="alert">{text("chat_worktree_control_load_failed")}</p>
      <Button type="button" size="sm" variant="outline" onClick={retry}>{text("retry_b8784c8d")}</Button>
    </div>}>
      <Loading fallback={<p role="status" class="px-2 py-1 text-xs text-muted-foreground">
        {text("chat_worktree_control")} · {text("loading_4927a53b")}
      </p>}>
        <Control {...props} />
      </Loading>
    </Errored>
  }}</Show>
}
