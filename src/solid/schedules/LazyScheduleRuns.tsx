import { createSignal, Errored, lazy, Loading, Show } from "solid-js"
import type { ComponentProps } from "@solidjs/web"
import { createRetryableImport } from "@/runtime/createRetryableImport"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { createScheduleDisplay } from "./scheduleDisplay"
import type { ScheduleRuns } from "./ScheduleRuns"

const runsUrl = "./ScheduleRuns.tsx"
const loadRuns = createRetryableImport<typeof import("./ScheduleRuns")>(
  () => import("./ScheduleRuns"),
  attempt => import(/* @vite-ignore */ `${runsUrl}?schedule-history-retry=${attempt}`),
)

export function LazyScheduleRuns(props: Omit<ComponentProps<typeof ScheduleRuns>, "display">) {
  const text = createUiText()
  // Keep the shared formatters in the loader so retries only need one fresh module URL.
  const display = createScheduleDisplay()
  const [attempt, setAttempt] = createSignal(1)
  return <Show when={attempt()} keyed>{(_attempt) => {
    const Runs = lazy(loadRuns, { export: "ScheduleRuns" })
    return <Errored fallback={() => <div class="flex flex-wrap items-center gap-2">
      <p role="alert">{text("could_not_load_content_1df3cf32", { v0: text("schedule_history") })}</p>
      <Button type="button" size="sm" variant="secondary" onClick={() => setAttempt(value => value + 1)}>
        {text("retry_b8784c8d")}
      </Button>
    </div>}>
      <Loading fallback={<p role="status">{text("loading_run_history_0ea0960f")}</p>}>
        <Runs {...props} display={display} />
      </Loading>
    </Errored>
  }}</Show>
}
