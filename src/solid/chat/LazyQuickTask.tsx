import { createSignal, Errored, lazy, Loading, Show } from "solid-js"
import { createRetryableImport } from "@/runtime/createRetryableImport"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import type { QuickEntry } from "./quickTaskChoice"

const selector = "./QuickTaskEntry.tsx"
const loadTask = createRetryableImport<typeof import("./QuickTaskEntry")>(
  () => import("./QuickTaskEntry"),
  index => import(/* @vite-ignore */ `${selector}?quick-task-retry=${index}`),
)

export function LazyQuickTask(props: { entry: QuickEntry; view: "QuickTaskEntry" | "QuickPath" }) {
  const text = createUiText()
  const [attempt, setAttempt] = createSignal(1)
  return <Show when={attempt()} keyed>{(_attempt) => {
    const View = lazy(loadTask, { export: props.view })
    return <Errored fallback={() => <div class="flex flex-wrap items-center gap-2 px-2 text-xs">
      <p role="alert">{text("quick_task_load_failed")}</p>
      <Button type="button" size="sm" variant="outline" onClick={() => setAttempt(value => value + 1)}>
        {text("retry_b8784c8d")}
      </Button>
    </div>}>
      <Loading fallback={<span role="status" class="px-2 text-xs text-muted-foreground">{text("loading_4927a53b")}</span>}>
        <View entry={props.entry} />
      </Loading>
    </Errored>
  }}</Show>
}
