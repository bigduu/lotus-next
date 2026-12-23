import { For, Show } from "solid-js"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../../ui/responsive-dialog"
import type { createLessonCorrections } from "./createLessonCorrections"

const labels = { section: "lesson_section", project: "lesson_project", global: "lesson_global" } as const

export function LessonCorrectionDialog(props: { controller: ReturnType<typeof createLessonCorrections> }) {
  const text = createUiText()
  const panel = () => props.controller.panel
  const busy = () => Boolean(panel()?.busy)
  return (
    <ResponsiveDialog open={Boolean(panel())} onOpenChange={open => { if (!open) props.controller.close() }}>
      <ResponsiveDialogContent class="gap-3 overflow-y-auto p-4 sm:p-5" dismissable={!busy()} showCloseButton={false}
        aria-busy={busy() ? "true" : "false"}>
        <ResponsiveDialogTitle>{text("lesson_review")}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription>{text("lesson_explain")}</ResponsiveDialogDescription>
        <Show when={panel()}>{p => (
          <>
            <Show when={p().error} fallback={
              <Show when={p().rows} fallback={<p role="status">{text("lesson_loading")}</p>}>
                {rows => (
                  <div class="grid min-w-0 gap-3 text-sm">
                    <For each={rows()} fallback={<p role="status">{text("lesson_empty")}</p>}>{row => {
                      const pending = () => row.result === "pending" || (!row.result && row.item.pending)
                      const withdraw = () => text(pending() ? "lesson_retry" : "lesson_withdraw")
                      return (
                        <Show when={!p().selection || p().selection?.source === row}>
                          <section class="grid min-w-0 gap-2 rounded-lg border p-3">
                            <div class="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                              <span class="shrink-0 rounded bg-muted px-1.5 py-0.5">{text(labels[row.item.scope])}</span>
                              <code class="truncate" title={row.item.id}>{row.item.id}</code>
                            </div>
                            <h3 class="break-words font-medium" dir="auto">{row.item.title || text("lesson_pending_source")}</h3>
                            <Show when={p().selection} fallback={
                              <Show when={!row.result || pending()} fallback={
                                <p role="status">{text(row.result === "once" ? "lesson_skipped" : "lesson_withdrawn")}</p>
                              }>
                                <Show when={pending()}><p role="status">{text("lesson_pending")}</p></Show>
                                <Show when={!row.item.can_withdraw && !row.item.can_skip}><p class="text-muted-foreground">{text("lesson_historical")}</p></Show>
                                <Show when={!row.item.can_withdraw && row.item.can_skip}><p class="text-muted-foreground">{text("lesson_temporary")}</p></Show>
                                <div class="flex flex-wrap gap-2">
                                  <Show when={row.item.can_skip && !pending()}>
                                    <Button size="sm" variant="outline" onClick={() => props.controller.choose(row, "once")}>{text("lesson_once")}</Button>
                                  </Show>
                                  <Show when={row.item.can_withdraw}>
                                    <Button size="sm" variant="outline" onClick={() => props.controller.choose(row, "withdraw")}>{withdraw()}</Button>
                                  </Show>
                                </div>
                              </Show>
                            }>{selection => (
                              <>
                                <p role="status">{text(selection().decision === "once" ? "lesson_once_confirm" : "lesson_withdraw_confirm")}</p>
                                <div class="flex flex-wrap justify-end gap-2">
                                  <Button size="sm" variant="outline" disabled={busy()} onClick={props.controller.back}>{text("lesson_back")}</Button>
                                  <Button size="sm" variant={selection().decision === "once" ? "default" : "destructive"}
                                    disabled={busy()} onClick={() => { void props.controller.confirm() }}>
                                    {busy() ? text("lesson_saving") : selection().decision === "once" ? text("lesson_once") : withdraw()}
                                  </Button>
                                </div>
                              </>
                            )}</Show>
                          </section>
                        </Show>
                      )
                    }}</For>
                  </div>
                )}
              </Show>
            }>{error => <p role="alert">{text(error() === "read" ? "lesson_read_error" : "lesson_write_error")}</p>}</Show>
            <div class="flex justify-end">
              <Button variant="outline" disabled={busy()} onClick={props.controller.close}>{text("lesson_close")}</Button>
            </div>
          </>
        )}</Show>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
