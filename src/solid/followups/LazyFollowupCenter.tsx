import { createSignal, Errored, lazy, Loading, Show } from "solid-js"
import type { ComponentProps } from "@solidjs/web"
import { importWithLocalPreloadRecovery } from "@/runtime/preloadErrorPolicy"
import { createUiText } from "../shell/uiText"
import type { FollowupCenter } from "./FollowupCenter"

const initial = () => import("./FollowupCenter")
// A browser can cache a rejected module URL for the life of the document.
const retry = () => import("./FollowupCenter.tsx?followup-retry")

export function LazyFollowupCenter(props: ComponentProps<typeof FollowupCenter>) {
  const text = createUiText()
  const [attempt, setAttempt] = createSignal(1)
  return <Show when={attempt()} keyed>{number => {
    const Center = lazy(() => importWithLocalPreloadRecovery(number === 1 ? initial : retry), { export: "FollowupCenter" })
    return <Errored fallback={() => <Show when={props.visible}>
      <div role="alert" class="flex shrink-0 items-center justify-center gap-3 border-b bg-muted px-3 py-1 text-sm">
        <span>{text("followups_load_failed")}</span>
        <button type="button" class="min-h-10 shrink-0 cursor-pointer rounded-md px-2 underline focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setAttempt(n => n + 1)}>{text("retry_b8784c8d")}</button>
      </div>
    </Show>}>
      <Loading fallback={null}><Center {...props} /></Loading>
    </Errored>
  }}</Show>
}
