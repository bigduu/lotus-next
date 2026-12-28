import { createSignal, Errored, lazy, Loading, omit, Show } from "solid-js"
import type { ComponentProps } from "@solidjs/web"
import { importWithLocalPreloadRecovery } from "@/runtime/preloadErrorPolicy"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import type { NewChatWorktreeControl } from "./NewChatWorktreeControl"

type ControlModule = typeof import("./NewChatWorktreeControl")
const selector = "./NewChatWorktreeControl.tsx"
let active: Promise<ControlModule> | undefined
let nextDownload = 0

// Browsers remember failed module URLs for the document. Share a pending or
// successful import across drafts and give each retry a fresh URL.
function loadControl(): Promise<ControlModule> {
  if (active) return active
  const index = nextDownload++
  active = importWithLocalPreloadRecovery<ControlModule>(() => index === 0
    ? import("./NewChatWorktreeControl")
    : import(/* @vite-ignore */ `${selector}?worktree-retry=${index}`))
    .catch(error => {
      active = undefined
      throw error
    })
  return active
}

export function LazyNewChatWorktreeControl(props: ComponentProps<typeof NewChatWorktreeControl> & { focusEditor: () => void }) {
  const text = createUiText()
  const [attempt, setAttempt] = createSignal(1)
  const retry = () => {
    // Restore focus before the button goes away, never on a late response.
    props.focusEditor()
    setAttempt(current => current + 1)
  }
  return <Show when={[props.projectId, attempt()]} keyed>{(_draft) => {
    const Control = lazy(loadControl, { export: "NewChatWorktreeControl" })
    return <Errored fallback={() => <div class="flex flex-wrap items-center gap-2 px-2 text-xs">
      <p role="alert">{text("chat_worktree_control_load_failed")}</p>
      <Button type="button" size="sm" variant="outline" onClick={retry}>{text("retry_b8784c8d")}</Button>
    </div>}>
      <Loading fallback={<p role="status" class="px-2 py-1 text-xs text-muted-foreground">
        {text("chat_worktree_control")} · {text("loading_4927a53b")}
      </p>}>
        <Control {...omit(props, "focusEditor")} />
      </Loading>
    </Errored>
  }}</Show>
}
