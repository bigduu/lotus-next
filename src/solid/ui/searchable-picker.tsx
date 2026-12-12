import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import { Check, ChevronDown, Search } from "@lucide/solid"

import { createUiText } from "../shell/uiText"
import { Button } from "./button"
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "./command"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"

export interface PickerOption {
  value: string
  label: string
  detail?: string
  pinned?: boolean
}

const pageSize = 5

export function SearchablePicker(props: {
  id?: string
  label: string
  searchLabel: string
  options: readonly PickerOption[]
  value: string
  onSelect: (value: string) => void
  disabled?: boolean
  selectedLabel?: string
  includeValueInLabel?: boolean
  title?: string
  leadingIcon?: JSX.Element
  triggerClass?: string
  placement?: "top-start" | "bottom-start"
}) {
  const [open, setOpen] = createSignal(false)
  const selectionId = createUniqueId()
  const selected = () => props.options.find((option) => option.value === props.value)
  const choiceLabel = () => props.selectedLabel ?? selected()?.label ?? props.label

  const Choices = () => {
    const text = createUiText()
    const [query, setQuery] = createSignal("")
    const [limit, setLimit] = createSignal(pageSize)
    let input: HTMLInputElement | undefined
    const matches = createMemo(() => {
      const words = query().trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean)
      if (words.length) return props.options.filter(({ label, detail }) => {
        const searchable = `${label} ${detail ?? ""}`.toLocaleLowerCase()
        return words.every((word) => searchable.includes(word))
      })
      const isPinned = (option: PickerOption) => option.pinned || option.value === props.value
      return [...props.options.filter(isPinned), ...props.options.filter((option) => !isPinned(option))]
    })

    return (
      <Command label={props.searchLabel} shouldFilter={false} defaultValue={props.value} autoHighlight={false} class="min-h-0">
        <div class="flex shrink-0 items-center gap-2 border-b px-3">
          <Search aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
          <CommandInput ref={(node) => { input = node }} value={query()} placeholder={props.searchLabel} class="h-9 min-w-0"
            onValueChange={(value) => { setQuery(value); setLimit(pageSize) }} />
        </div>
        <CommandList label={props.label} class="min-h-0 overscroll-y-contain p-1">
          <For each={matches().slice(0, limit())} keyed={(option) => option.value}>{(option) => (
            <CommandItem value={option().value} class="gap-2 rounded-lg px-2.5 py-1.5" disabled={props.disabled}
              onSelect={(value) => { setOpen(false); props.onSelect(value) }}>
              <span class="min-w-0 flex-1 break-words">
                <span class="block text-sm font-medium">{option().label}</span>
                <Show when={option().detail}>{(detail) => <span class="block text-xs text-muted-foreground">{detail()}</span>}</Show>
              </span>
              <Show when={props.value === option().value}>
                <Check aria-hidden="true" class="size-4 shrink-0 text-primary" />
              </Show>
            </CommandItem>
          )}</For>
        </CommandList>
        <CommandEmpty class="px-3 pb-3 text-xs text-muted-foreground">{text("no_matching_options_e4a57cc0")}</CommandEmpty>
        <Show when={matches().length > limit()}>
          <Button type="button" variant="ghost" size="sm" class="shrink-0"
            onClick={() => { setLimit((current) => current + pageSize); input?.focus({ preventScroll: true }) }}>
            {text("picker_show_more")}
          </Button>
        </Show>
      </Command>
    )
  }

  return (
    <Popover open={open()} onOpenChange={setOpen} placement={props.placement ?? "bottom-start"} fitViewport>
      <PopoverTrigger id={props.id} type="button" title={props.title ?? selected()?.detail}
        aria-label={props.includeValueInLabel && choiceLabel() !== props.label ? `${props.label} · ${choiceLabel()}` : props.label}
        aria-describedby={props.value && !props.includeValueInLabel ? selectionId : undefined} disabled={props.disabled || !props.options.length}
        class={props.triggerClass ?? "button-interaction flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md border bg-background px-3 py-1 text-start text-sm outline-none hover:bg-accent disabled:opacity-50"}>
        {props.leadingIcon}
        <span id={selectionId} class="min-w-0 flex-1 truncate">{choiceLabel()}</span>
        <ChevronDown aria-hidden="true" class="size-3 shrink-0 opacity-60" />
      </PopoverTrigger>
      <PopoverContent aria-label={props.searchLabel} clipToViewport
        class="flex w-80 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl p-0 shadow-xl"
        style={{ "max-height": "min(21rem, var(--kb-popper-content-available-height, 100dvh))" }}>
        <Show when={open()}><Choices /></Show>
      </PopoverContent>
    </Popover>
  )
}
