import { MessageSquare, MessagesSquare, Plus, Search, Settings, SquarePen } from "@lucide/solid"
import { createMemo, createSignal, For, Show } from "solid-js"
import { Dynamic } from "@solidjs/web"
import type { DiscussionBinding } from "@services/discussions"
import { discussionProjectId } from "@/lib/discussionProject"
import type { ChatItem } from "@shared/types/chatMessages"
import { isCommandComposing } from "@/lib/commandComposition"
import { sessionDisplayTitle } from "@/lib/supervisor"
import { restoreCommandFocus } from "@/lib/commandFocusReturn"
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog"
import { Command, CommandInput, CommandItem, CommandList } from "../ui/command"
import { createUiText } from "./uiText"

type Item = { key: string; label: string; detail?: string; icon: typeof Plus; run: () => void }
const conversationLimit = 50

function titleMatches<T>(entries: T[], value: string, displayTitle: (entry: T) => string | undefined) {
  const exact: T[] = []
  const partial: T[] = []
  for (const entry of entries) {
    const title = displayTitle(entry)?.toLowerCase()
    if (title === undefined) continue
    if (!title.includes(value)) continue
    if (!value || title === value) exact.push(entry)
    else if (partial.length < conversationLimit) partial.push(entry)
    if (exact.length === conversationLimit) break
  }
  return exact.concat(partial).slice(0, conversationLimit)
}

export function CommandPalette(props: {
  chats: ChatItem[]
  discussions?: {
    bindings: DiscussionBinding[]
    onSelect: (id: string) => void
    projectName: (id: string) => string | undefined
  }
  onClose: () => void
  onSelect: (id: string) => void
  onNewChat: () => void
  onSettings: () => void
  onFocusComposer?: () => void
  getReturnFocusTarget: () => HTMLElement | null
}) {
  const text = createUiText()
  const [query, setQuery] = createSignal("")
  const sessionsById = createMemo(() => new Map(props.chats.map(chat => [chat.id, chat])))
  const items = createMemo<Item[]>(() => {
    const value = query().trim().toLowerCase()
    const actions: Item[] = [
      { key: "new", label: text("new_conversation_6897a8ef"), icon: Plus, run: props.onNewChat },
      { key: "settings", label: text("system_settings_68ea5dd4"), icon: Settings, run: props.onSettings },
    ]
    if (props.onFocusComposer) {
      actions.push({ key: "composer", label: text("first_conversation_show_composer"), icon: SquarePen, run: props.onFocusComposer })
    }
    const botName = text("personal_bot_title")
    const chats = titleMatches(props.chats, value, chat => chat.kind !== "child" && !chat.parentSessionId
      ? sessionDisplayTitle(chat, botName) ?? "" : undefined)
    const rooms = titleMatches(props.discussions?.bindings ?? [], value, room => room.title)
    // Give both types a share of the list, borrowing unused slots from either side.
    const chatSlots = Math.max(conversationLimit / 2, conversationLimit - rooms.length)
    const sessions: Item[] = []
    const detail = (type: string, id?: string | null) => {
      const name = id && props.discussions?.projectName(id)
      return name ? `${type} · ${name}` : type
    }
    for (const chat of chats.slice(0, chatSlots)) {
      sessions.push({
        key: `session:${chat.id}`,
        label: sessionDisplayTitle(chat, botName) || text("new_session_c57c30bc"),
        detail: rooms.length ? detail(text("session_a6328025"), chat.config?.projectId) : undefined,
        icon: MessageSquare,
        run: () => props.onSelect(chat.id),
      })
    }
    if (rooms.length) {
      for (const room of rooms.slice(0, conversationLimit - sessions.length)) {
        sessions.push({
          key: `discussion:${room.group_id}`,
          label: room.title,
          detail: detail(text("discussion_title"), discussionProjectId(room, id => sessionsById().get(id))),
          icon: MessagesSquare,
          run: () => props.discussions?.onSelect(room.group_id),
        })
      }
    }
    if (value && rooms.length) {
      const exact = (item: Item) => Number(item.label.toLowerCase() === value)
      sessions.sort((left, right) => exact(right) - exact(left))
    }
    return [...actions.filter((item) => !value || item.label.toLowerCase().includes(value)), ...sessions]
  })

  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose() }}>
      <DialogContent data-command-palette="" showCloseButton={false}
        class="top-[12vh] grid w-full max-w-[calc(100%-2rem)] translate-y-0 gap-0 overflow-hidden rounded-2xl bg-popover p-0 shadow-2xl sm:max-w-lg"
        onEscapeKeyDown={(event: KeyboardEvent) => { if (isCommandComposing(event)) event.preventDefault() }}
        onCloseAutoFocus={(event: Event) => {
          event.preventDefault()
          restoreCommandFocus(props.getReturnFocusTarget())
        }}>
        <DialogTitle class="sr-only">{text("search_sessions_or_actions_b2a0f9e8")}</DialogTitle>
        <Command shouldFilter={false} label={text("search_sessions_or_actions_b2a0f9e8")}>
          <div class="flex items-center gap-2 border-b px-3">
            <Search class="size-4 shrink-0 text-muted-foreground" />
            <CommandInput value={query()} onValueChange={setQuery}
              placeholder={text("search_sessions_or_actions_b2a0f9e8")}
              class="w-full bg-transparent py-3 text-sm outline-none placeholder:text-muted-foreground" />
          </div>
          <CommandList label={text("options_c9710c82")} class="chat-options max-h-80 p-1">
            <Show when={!items().length}>
              <p role="status" class="px-3 py-6 text-center text-sm text-muted-foreground">{text("no_matches_7a54f3fc")}</p>
            </Show>
            <For each={items()} keyed={(item) => item.key}>{(item, index) => {
              return <CommandItem position={index()} value={item().key} onSelect={() => { item().run(); props.onClose() }}
                class="w-full gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-accent/60">
                <Dynamic component={item().icon} class="size-4 shrink-0 text-muted-foreground" />
                <span class="truncate">{item().label}</span>
                <Show when={item().detail}>{detail => (
                  <span class="ml-auto max-w-[50%] shrink-0 truncate text-xs text-muted-foreground" title={detail()}>{detail()}</span>
                )}</Show>
              </CommandItem>
            }}</For>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}
