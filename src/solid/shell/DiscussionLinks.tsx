import { ChevronDown, ChevronRight } from "@lucide/solid"
import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import type { DiscussionBinding } from "@services/discussions"
import type { ChatItem } from "@shared/types/chatMessages"
import { cn } from "@/lib/utils"
import { LazySearchablePicker } from "../ui/LazySearchablePicker"
import { createUiText } from "./uiText"

const previewSize = 3

export function DiscussionLinks(props: {
  room: DiscussionBinding
  sessions: ReadonlyMap<string, ChatItem>
  current: string | null
  disabled: boolean
  onSelect: (id: string) => void
  children: JSX.Element
}) {
  const text = createUiText()
  const listId = createUniqueId()
  const [expanded, setExpanded] = createSignal(false)
  const links = createMemo(() => {
    if (!expanded()) return []
    const sessions = props.sessions
    const seen = new Set<string>()
    return props.room.local_members.flatMap(link => {
      const chat = sessions.get(link.session_id)
      if (chat?.kind !== "root" || !link.session_birth || chat.createdAtExact !== link.session_birth || seen.has(chat.id)) return []
      seen.add(chat.id)
      return [{ id: chat.id, value: JSON.stringify([chat.id, link.session_birth]), label: chat.title || text("new_session_c57c30bc") }]
    })
  })
  // Keep existing shortcuts in place while expanded, even when a member is prepended.
  const preview = createMemo<ReturnType<typeof links>>(previous => {
    const available = new Map(links().map(link => [link.value, link]))
    const kept = []
    for (const item of previous ?? []) {
      const current = available.get(item.value)
      if (current) {
        kept.push(current)
        available.delete(item.value)
      }
    }
    return [...kept, ...available.values()].slice(0, previewSize)
  })
  const summary = () => {
    const count = links().length
    if (count) return text("discussion_links_count", { count })
    return props.room.local_members.length ? text("discussion_links_unavailable") : text("discussion_links_empty")
  }
  const allLabel = () => text("discussion_links_all", { count: links().length })
  const select = (value: string) => {
    const link = links().find(entry => entry.value === value)
    if (link && !props.disabled) props.onSelect(link.id)
  }

  return (
    <div class="min-w-0">
      <div class="flex min-w-0 items-center">
        <button type="button" data-discussion-links-toggle={props.room.group_id}
          class="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          aria-label={text("discussion_links_toggle", { v0: props.room.title })}
          aria-expanded={expanded() ? "true" : "false"} aria-controls={listId} disabled={props.disabled}
          onClick={() => setExpanded(!expanded())}>
          <Show when={expanded()} fallback={<ChevronRight class="size-3.5" aria-hidden="true" />}>
            <ChevronDown class="size-3.5" aria-hidden="true" />
          </Show>
        </button>
        {props.children}
      </div>
      <div id={listId} hidden={!expanded()}>
        <Show when={expanded()}>
          <div data-discussion-links={props.room.group_id} class="mb-1 ml-2 min-w-0 border-l border-border pl-2">
            <p class="px-2 py-1 text-xs text-muted-foreground">
              {summary()}
            </p>
            <For each={preview()} keyed={entry => entry.value}>{entry =>
              <button type="button" data-linked-session={entry().id} title={entry().label}
                disabled={props.disabled} aria-current={entry().id === props.current ? "page" : undefined}
                class={cn("block w-full min-w-0 truncate rounded-md px-2 py-1.5 text-left text-sm hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                  entry().id === props.current && "bg-sidebar-accent")}
                onClick={() => select(entry().value)}>{entry().label}</button>
            }</For>
            <Show when={links().length > previewSize}>
              <LazySearchablePicker label={allLabel()} selectedLabel={allLabel()}
                searchLabel={text("search_sessions_feb95554")} options={links()} disabled={props.disabled}
                value={links().find(link => link.id === props.current)?.value ?? ""} onSelect={select}
                triggerClass="flex w-full min-w-0 items-center gap-1 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring" />
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}
