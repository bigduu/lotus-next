import { ThumbsDown, ThumbsUp } from "@lucide/solid"
import { Show } from "solid-js"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogDescription, ResponsiveDialogTitle } from "../../ui/responsive-dialog"
import { Textarea } from "../../ui/textarea"
import type { AnswerRating, createMessageActions } from "./createMessageActions"

const failureText = {
  unconfirmed: "answer_retry_unconfirmed",
  blocked: "answer_retry_blocked",
  changed: "answer_retry_request_changed",
} as const

export function AnswerRetryDialog(props: { controller: ReturnType<typeof createMessageActions> }) {
  const text = createUiText()
  const draft = () => props.controller.answerRetry
  const busy = () => props.controller.retryingAnswer
  const editable = () => !busy() && draft()?.unconfirmedOperationId === undefined && draft()?.failure !== "changed"
  const chooseRating = (rating: AnswerRating) =>
    props.controller.updateAnswerRetry({ rating: draft()?.rating === rating ? null : rating })

  return (
    <ResponsiveDialog open={Boolean(draft())} onOpenChange={(open) => { if (!open) props.controller.cancelAnswerRetry() }}>
      <ResponsiveDialogContent class="gap-3 overflow-y-auto p-4 sm:p-5" dismissable={!busy()} showCloseButton={false}
        aria-busy={busy() ? "true" : "false"} onCloseAutoFocus={(event: Event) => event.preventDefault()}>
        <ResponsiveDialogTitle>{text("answer_retry_title")}</ResponsiveDialogTitle>
        <ResponsiveDialogDescription>{text("answer_retry_description")}</ResponsiveDialogDescription>
        <Show when={draft()}>{(current) => (
          <>
            <blockquote class="max-h-32 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/50 px-3 py-2 text-sm">
              {current().excerpt}
            </blockquote>
            <div role="group" aria-label={text("answer_retry_rating")} class="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant={current().rating === "helpful" ? "default" : "outline"}
                aria-pressed={current().rating === "helpful" ? "true" : "false"} disabled={!editable()} onClick={() => chooseRating("helpful")}>
                <ThumbsUp aria-hidden="true" />{text("answer_retry_helpful")}
              </Button>
              <Button type="button" size="sm" variant={current().rating === "needsImprovement" ? "default" : "outline"}
                aria-pressed={current().rating === "needsImprovement" ? "true" : "false"} disabled={!editable()} onClick={() => chooseRating("needsImprovement")}>
                <ThumbsDown aria-hidden="true" />{text("answer_retry_improve")}
              </Button>
            </div>
            <label class="grid gap-1.5 text-sm">
              {text("answer_retry_note")}
              <Textarea class="min-h-16" value={current().note} maxlength={1000} readonly={!editable()}
                onInput={(event) => props.controller.updateAnswerRetry({ note: event.currentTarget.value })} />
            </label>
            <Show when={current().failure}>{(failure) => (
              <p role="alert" class="text-sm text-destructive">
                {text(failureText[failure()])}
              </p>
            )}</Show>
            <div class="flex justify-end gap-2">
              <Button type="button" size="sm" variant="outline" disabled={busy()} onClick={props.controller.cancelAnswerRetry}>
                {text("cancel_2cd0f3be")}
              </Button>
              <Button type="button" size="sm"
                disabled={current().failure === "changed" || !props.controller.allows("retryAnswer", current().target)}
                onClick={props.controller.submitAnswerRetry}>
                {text("answer_retry_submit")}
              </Button>
            </div>
          </>
        )}</Show>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
