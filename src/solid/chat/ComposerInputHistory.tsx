import { History } from "@lucide/solid"
import { createMemo, For, Show } from "solid-js"
import { isDeliveredMessage, type ChatItem, type UserMessage } from "@shared/types/chatMessages"
import { compareRfc3339Instants } from "@shared/utils/compareRfc3339Instants"
import { composerIconButtonClassName } from "@/lib/composer/composerStyles"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu"

const historyLimit = 20
const previewLimit = 180

function recentSentText(session: ChatItem | null) {
  const entries: UserMessage[] = []
  if (!session) return entries
  const { messages, createdAtExact, createdByScheduleId } = session
  for (let index = messages.length - 1; index >= 0 && entries.length < historyLimit; index -= 1) {
    const message = messages[index]
    if (message.role !== "user" || !("content" in message) || isDeliveredMessage(message) || message.isError) continue
    if (!message.content.trim()) continue
    // Schedule seeds are untyped User rows. A copied snapshot also preserves its source timestamps.
    const inherited = createdAtExact && compareRfc3339Instants(message.createdAt, createdAtExact) < 0
    if (message.submittedByUser || (!createdByScheduleId && !inherited)) entries.push(message)
  }
  return entries
}

export function ComposerInputHistory(props: {
  session: ChatItem | null
  canRestore: boolean
  onSelect: (content: string) => boolean
  onRestore: () => boolean
  focusEditor: () => void
}) {
  const text = createUiText()
  const entries = createMemo(() => recentSentText(props.session))
  const label = () => text("composer_sent_text_history")
  let focusEditorOnClose = false

  return (
    <DropdownMenu placement="top-start">
      <DropdownMenuTrigger as={Button} type="button" variant="ghost" size="icon"
        class={composerIconButtonClassName} aria-label={label()} title={label()}
        disabled={!entries().length && !props.canRestore}>
        <History class="size-4" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label={label()}
        class="max-h-[min(18rem,var(--kb-popper-content-available-height))] w-80 max-w-[calc(100vw-24px)] overscroll-contain"
        onCloseAutoFocus={() => {
          if (!focusEditorOnClose) return
          focusEditorOnClose = false
          // Move focus after Kobalte has returned it to the trigger.
          queueMicrotask(props.focusEditor)
        }}>
        <Show when={props.canRestore}>
          <DropdownMenuItem onSelect={() => { focusEditorOnClose = props.onRestore() }}>
            {text("composer_restore_previous_draft")}
          </DropdownMenuItem>
          <Show when={entries().length}><DropdownMenuSeparator /></Show>
        </Show>
        <For each={entries()}>{(entry) => {
          const content = entry.content.trim()
          const preview = content.length > previewLimit ? `${content.slice(0, previewLimit)}…` : content
          return (
            <DropdownMenuItem onSelect={() => { focusEditorOnClose = props.onSelect(entry.content) }}>
              <span class="min-w-0 truncate">{preview}</span>
            </DropdownMenuItem>
          )
        }}</For>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
