import { X } from "@lucide/solid"
import { For, Show, createMemo, createSignal, createUniqueId } from "solid-js"
import type { DiscussionMember } from "@services/discussions"
import { isCommandComposing } from "@/lib/commandComposition"
import { cn } from "@/lib/utils"
import { Textarea } from "../ui/textarea"

export function createDiscussionRecipients(multiple: () => boolean) {
  const [selection, setSelection] = createSignal<string[]>([])
  const ids = createMemo(() => multiple() ? selection() : selection().slice(0, 1))
  const add = (id: string) => setSelection(previous =>
    multiple() ? (previous.includes(id) ? previous : [...previous, id]) : [id])
  const remove = (id: string) => setSelection(previous => previous.filter(entry => entry !== id))
  const keepAvailable = (members: readonly DiscussionMember[]) => setSelection(previous =>
    previous.every(id => members.some(member => member.id === id))
      ? previous : previous.filter(id => members.some(member => member.id === id)))
  return { ids, add, remove, keepAvailable, clear: () => setSelection([]) }
}

export function DiscussionRecipientChips(props: {
  ids: readonly string[]
  members: readonly DiscussionMember[]
  disabled?: boolean
  label: (name: string) => string
  onRemove: (id: string) => void
}) {
  const selected = () => props.ids.map(id => props.members.find(member => member.id === id))
    .filter((member): member is DiscussionMember => !!member)
  return <Show when={selected().length}>
    <div class="flex flex-wrap gap-1 px-2 pt-2">
      <For each={selected()}>{member =>
        <button type="button" class="inline-flex max-w-full items-center gap-1.5 rounded-md bg-teal-500/12 px-2 py-1 text-xs font-medium text-teal-800 outline-none focus-visible:ring-2 focus-visible:ring-ring dark:text-teal-200"
          onClick={() => props.onRemove(member.id)} disabled={props.disabled} aria-label={props.label(member.name)}>
          <span class="truncate">@{member.name}</span><X class="size-3 shrink-0" />
        </button>}
      </For>
    </div>
  </Show>
}

function mentionAtCaret(value: string, caret: number) {
  const prefix = value.slice(0, caret)
  const start = Math.max(prefix.lastIndexOf("@"), prefix.lastIndexOf("＠"))
  if (start < 0 || /[A-Za-z0-9._%+@-]/.test(prefix[start - 1] ?? "")) return undefined
  const query = prefix.slice(start + 1)
  if (query.length > 96 || query.includes("\n")) return undefined
  return { start, caret, query: query.trim().normalize("NFKC").toLowerCase() }
}

export function DiscussionMentionInput(props: {
  value: string
  label: string
  placeholder: string
  suggestionLabel: string
  members: readonly DiscussionMember[]
  selected: readonly string[]
  rows: number
  class?: string
  disabled?: boolean
  inputRef?: (element: HTMLTextAreaElement) => void
  onInput: (value: string) => void
  onMention: (id: string) => void
  onEnter?: (form: HTMLFormElement | null) => void
}) {
  const listId = createUniqueId()
  const [caret, setCaret] = createSignal<number | undefined>()
  const [active, setActive] = createSignal(0)
  let editor: HTMLTextAreaElement | undefined
  const query = createMemo(() => {
    const cursor = caret()
    return props.disabled || cursor === undefined ? undefined : mentionAtCaret(props.value, cursor)
  })
  const suggestions = createMemo(() => {
    const current = query()
    if (!current) return []
    return props.members.filter(member => !props.selected.includes(member.id) &&
      [member.name, member.role].some(value => value.normalize("NFKC").toLowerCase().includes(current.query)))
  })
  const selectedIndex = () => Math.min(active(), suggestions().length - 1)
  const optionId = (index: number) => `${listId}-${index}`
  const updateCaret = (input: HTMLTextAreaElement) => {
    const start = input.selectionStart
    setCaret(start === input.selectionEnd ? start : undefined)
    setActive(0)
  }
  const choose = (member: DiscussionMember) => {
    const current = query()
    if (!current || !editor) return
    props.onInput(props.value.slice(0, current.start) + props.value.slice(current.caret))
    props.onMention(member.id)
    setCaret(undefined)
    editor.focus()
    editor.setSelectionRange(current.start, current.start)
  }
  return <div class="relative min-w-0">
    <Textarea ref={element => { editor = element; props.inputRef?.(element) }}
      class={props.class} rows={props.rows} maxlength={4096} aria-label={props.label}
      aria-autocomplete="list" aria-controls={suggestions().length ? listId : undefined}
      aria-activedescendant={suggestions().length ? optionId(selectedIndex()) : undefined}
      placeholder={props.placeholder} value={props.value} disabled={props.disabled}
      onBlur={() => setCaret(undefined)}
      onClick={event => updateCaret(event.currentTarget)}
      onInput={event => {
        props.onInput(event.currentTarget.value)
        if (!("isComposing" in event && event.isComposing)) updateCaret(event.currentTarget)
      }}
      onCompositionStart={() => setCaret(undefined)}
      onCompositionEnd={event => updateCaret(event.currentTarget)}
      onKeyUp={event => {
        if (!isCommandComposing(event) && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
          updateCaret(event.currentTarget)
        }
      }}
      onKeyDown={event => {
        if (isCommandComposing(event)) return
        const matches = suggestions()
        if (matches.length) {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault()
            const direction = event.key === "ArrowDown" ? 1 : -1
            const next = (selectedIndex() + direction + matches.length) % matches.length
            setActive(next)
            document.getElementById(optionId(next))?.scrollIntoView({ block: "nearest" })
            return
          }
          if (event.key === "Escape") {
            event.preventDefault()
            setCaret(undefined)
            return
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault()
            choose(matches[selectedIndex()]!)
            return
          }
        }
        if (event.key === "Enter" && !event.shiftKey && props.onEnter) {
          event.preventDefault()
          props.onEnter(event.currentTarget.form)
        }
      }} />
    <Show when={suggestions().length}>
      <div id={listId} role="listbox" aria-label={props.suggestionLabel}
        class="absolute bottom-full left-0 z-20 mb-1 max-h-56 w-full max-w-sm overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
        <For each={suggestions()}>{(member, index) =>
          <button type="button" role="option" tabindex={-1} id={optionId(index())}
            aria-selected={selectedIndex() === index() ? "true" : "false"}
            class={cn("flex w-full min-w-0 flex-col rounded-sm px-2 py-1.5 text-left text-sm hover:bg-muted",
              selectedIndex() === index() && "bg-muted")}
            onPointerDown={event => event.preventDefault()} onClick={() => choose(member)}>
            <span class="w-full truncate">@{member.name}</span>
            <Show when={member.role}><span class="w-full truncate text-xs text-muted-foreground">{member.role}</span></Show>
          </button>}
        </For>
      </div>
    </Show>
  </div>
}
