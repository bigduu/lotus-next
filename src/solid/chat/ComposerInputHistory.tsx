import { History } from "@lucide/solid"
import { createMemo, createSignal, For, Show } from "solid-js"
import { isDeliveredMessage, type ChatItem, type Message, type UserMessage } from "@shared/types/chatMessages"
import { compareRfc3339Instants } from "@shared/utils/compareRfc3339Instants"
import { getBackendStorageScope } from "@services/api"
import { composerIconButtonClassName } from "@/lib/composer/composerStyles"
import { createUiText } from "../shell/uiText"
import { Button } from "../ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../ui/dropdown-menu"
import { createHistoryPrefix } from "../workbench/review/createHistoryPrefix"

const historyLimit = 20
const previewLimit = 180

function isSentText(message: Message, createdAt: string | undefined, scheduled: boolean): message is UserMessage {
  if (message.role !== "user" || !("content" in message) || isDeliveredMessage(message) || message.isError) return false
  if (!message.content.trim()) return false
  // Schedule seeds are untyped User rows. A copied snapshot also preserves its source timestamps.
  const inherited = createdAt && compareRfc3339Instants(message.createdAt, createdAt) < 0
  return Boolean(message.submittedByUser || (!scheduled && !inherited))
}

function recentSentText(messages: readonly Message[], include: (message: Message) => message is UserMessage) {
  const entries: UserMessage[] = []
  for (let index = messages.length - 1; index >= 0 && entries.length < historyLimit; index -= 1) {
    const message = messages[index]
    if (include(message)) entries.push(message)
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
  const [open, setOpen] = createSignal(false)
  const createdAt = createMemo(() => props.session?.createdAtExact)
  const scheduled = createMemo(() => Boolean(props.session?.createdByScheduleId))
  const include = createMemo(() => {
    const birth = createdAt()
    const fromSchedule = scheduled()
    return (message: Message): message is UserMessage => isSentText(message, birth, fromSchedule)
  })
  const recent = createMemo(() => recentSentText(props.session?.messages ?? [], include()))
  const missing = createMemo(() => historyLimit - recent().length)
  const selection = createMemo(() => ({ limit: missing(), include: include() }))
  const prefix = createHistoryPrefix({
    sessionId: () => props.session?.id ?? null,
    connectionScope: getBackendStorageScope,
    enabled: () => open() && missing() > 0,
    selection,
  })
  const entries = createMemo(() => [...recent(), ...recentSentText(prefix().messages, include())])
  const label = () => text("composer_sent_text_history")
  let focusEditorOnClose = false

  return (
    <DropdownMenu placement="top-start" open={open()} onOpenChange={setOpen}>
      <DropdownMenuTrigger as={Button} type="button" variant="ghost" size="icon"
        class={composerIconButtonClassName} aria-label={label()} title={label()}
        disabled={!entries().length && !props.canRestore && !prefix().canRead}>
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
        <Show when={prefix().status}>
          {(status) => <DropdownMenuLabel role="status" class="font-normal text-muted-foreground">
            {text(status() === "loading" ? "loading_earlier_messages" : "load_earlier_messages_failed")}
          </DropdownMenuLabel>}
        </Show>
        <Show when={!entries().length && !props.canRestore && !prefix().status}>
          <DropdownMenuLabel role="status" class="font-normal text-muted-foreground">{text("composer_empty_sent_text_history")}</DropdownMenuLabel>
        </Show>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
