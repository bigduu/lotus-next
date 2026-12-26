import MessageCircleQuestionMark from "@lucide/solid/icons/message-circle-question-mark"
import ShieldCheck from "@lucide/solid/icons/shield-check"
import { Show } from "solid-js"
import type { PendingRequest } from "@services/tickets/types"
import { createUiText } from "../../shell/uiText"

export function RequestBadge(props: { kind: PendingRequest["kind"]["kind"] }) {
  const text = createUiText()
  return <Show when={props.kind === "approval"} fallback={
    <span class="inline-flex items-center gap-1 rounded-md bg-[var(--workspace-tint,var(--accent))] px-1.5 py-1 text-xs font-medium text-[color:var(--workspace-accent,var(--primary))]">
      <MessageCircleQuestionMark class="size-3.5 shrink-0" aria-hidden="true" />{text("project_work_question")}
    </span>
  }>
    <span class="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-1 text-xs font-medium text-amber-800 dark:text-amber-300">
      <ShieldCheck class="size-3.5 shrink-0" aria-hidden="true" />{text("project_work_approval")}
    </span>
  </Show>
}
