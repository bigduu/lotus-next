import { CalendarClock } from "@lucide/solid"
import { createSignal, Show } from "solid-js"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "../ui/dialog"
import { LazyScheduleRuns } from "../schedules/LazyScheduleRuns"
import { createUiText } from "./uiText"

export function ScheduleHistory(props: {
  scheduleId: string
  onOpenRun: (sessionId: string, messageId?: string) => void
}) {
  const text = createUiText()
  const [open, setOpen] = createSignal(false)
  return <Dialog open={open()} onOpenChange={setOpen}>
    <DialogTrigger class="shrink-0 rounded-md p-2 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
      title={text("schedule_history")} aria-label={text("schedule_history")}>
      <CalendarClock class="size-4" />
    </DialogTrigger>
    <DialogContent responsive class="gap-3 overflow-y-auto p-4" closeLabel={text("close_3fd47edc")}>
      <DialogTitle>{text("schedule_history")}</DialogTitle>
      <Show when={open()}>
        <LazyScheduleRuns scheduleId={props.scheduleId} revision={0} onOpenRun={(id, messageId) => {
          setOpen(false)
          props.onOpenRun(id, messageId)
        }} />
      </Show>
    </DialogContent>
  </Dialog>
}
