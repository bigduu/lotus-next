import { createMemo, createUniqueId, onSettled, Show, useContext } from "solid-js"
import type { JSX } from "@solidjs/web"
import * as SelectPrimitive from "@kobalte/core/select"
import { Check, ChevronDown } from "@lucide/solid"

import { surfaceMotion } from "@shared/theme/motion"
import { cn } from "@/lib/utils"

import { DialogLayerMount } from "./layer-scope"

export interface SelectOption {
  value: string
  label: string
  description?: string
  disabled?: boolean
}

interface SelectProps {
  options: SelectOption[]
  value?: string
  defaultValue?: string
  onValueChange?: (value: string) => void
  placeholder?: string
  label: string
  describedBy?: string
  listDescription?: string
  placement?: "top-start" | "bottom-start"
  name?: string
  disabled?: boolean
  required?: boolean
  size?: "sm" | "default"
  selectOnly?: boolean
  openOnType?: boolean
  includeValueInLabel?: boolean
  leadingIcon?: JSX.Element
  class?: string
}

type SelectItemProps = SelectPrimitive.SelectRootItemComponentProps<SelectOption>

function SelectItem(props: SelectItemProps) {
  return (
    <SelectPrimitive.Item
      item={props.item}
      data-slot="select-item"
      class="focus:bg-accent focus:text-accent-foreground data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground [&_svg:not([class*='text-'])]:text-muted-foreground relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
    >
      <span class="absolute right-2 flex size-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator><Check class="size-4" /></SelectPrimitive.ItemIndicator>
      </span>
      <Show when={props.item.rawValue.description} fallback={
        <SelectPrimitive.ItemLabel>{props.item.rawValue.label}</SelectPrimitive.ItemLabel>
      }>
        <span class="min-w-0 whitespace-normal">
          <SelectPrimitive.ItemLabel class="block font-medium">{props.item.rawValue.label}</SelectPrimitive.ItemLabel>
          <SelectPrimitive.ItemDescription class="block text-xs text-muted-foreground">{props.item.rawValue.description}</SelectPrimitive.ItemDescription>
        </span>
      </Show>
    </SelectPrimitive.Item>
  )
}

function SelectContent(props: { description?: string }) {
  const descriptionId = createUniqueId()
  const select = SelectPrimitive.useSelectContext()
  const dialogMount = useContext(DialogLayerMount)

  return (
    // Keep a nested listbox in the modal focus scope and accessibility tree.
    <SelectPrimitive.Portal mount={dialogMount()}>
      <SelectPrimitive.Content
        data-slot="select-content"
        data-state={select.isOpen() ? "open" : "closed"}
        class={cn(
          surfaceMotion,
          props.description && "w-80 max-w-[calc(100vw-1.5rem)]",
          "bg-popover text-popover-foreground relative z-[140] max-h-(--kb-popper-content-available-height) min-w-[8rem] origin-(--kb-select-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-md border shadow-md",
        )}
      >
        <Show when={props.description}>
          <p id={descriptionId} class="border-b px-3 py-2 text-xs text-muted-foreground">{props.description}</p>
        </Show>
        <SelectPrimitive.Listbox data-slot="select-viewport" aria-describedby={props.description ? descriptionId : undefined} class="p-1 outline-none" />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

type SelectTriggerProps = Pick<SelectProps, "label" | "size" | "class" | "describedBy" | "placeholder" | "selectOnly" | "openOnType" | "leadingIcon" | "includeValueInLabel">

function SelectTrigger(props: SelectTriggerProps) {
  const select = SelectPrimitive.useSelectContext()
  const valueLabel = () => select.selectedOptions()[0]?.label ?? props.placeholder
  onSettled(() => {
    if (!props.openOnType) return
    const trigger = select.triggerRef()
    if (!trigger) return
    // Kobalte otherwise commits a matching option from the closed trigger.
    const openBeforeSelection = (event: KeyboardEvent) => {
      if (event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey
        || trigger.matches(":disabled")) return
      event.stopImmediatePropagation()
      if (event.isComposing || event.altKey || event.defaultPrevented) return
      event.preventDefault()
      if (!select.isOpen()) select.open("first")
    }
    trigger.addEventListener("keydown", openBeforeSelection, true)
    return () => { trigger.removeEventListener("keydown", openBeforeSelection, true) }
  })
  return (
    <SelectPrimitive.Trigger
      role={props.selectOnly ? "combobox" : undefined}
      aria-label={props.includeValueInLabel && valueLabel() ? `${props.label} · ${valueLabel()}` : props.label}
      aria-describedby={props.describedBy}
      data-slot="select-trigger"
      data-size={props.size ?? "default"}
      data-state={select.isOpen() ? "open" : "closed"}
      data-placeholder={select.selectedOptions().length ? undefined : ""}
      class={cn(
        "border-input data-[placeholder]:text-muted-foreground [&_svg:not([class*='text-'])]:text-muted-foreground aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:bg-input/30 dark:hover:bg-input/50 flex w-fit items-center justify-between gap-2 rounded-md border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none disabled:cursor-not-allowed disabled:opacity-50 data-[size=default]:h-9 data-[size=sm]:h-8 *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-2 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        props.class,
      )}
    >
      {props.leadingIcon}
      {props.selectOnly ? (
        <span data-slot="select-value">{valueLabel()}</span>
      ) : (
        <SelectPrimitive.Value<SelectOption> data-slot="select-value">
          {(state) => state.selectedOption()?.label ?? props.placeholder}
        </SelectPrimitive.Value>
      )}
      <SelectPrimitive.Icon aria-hidden="true"><ChevronDown class={props.selectOnly ? "size-3 opacity-50" : "size-4 opacity-50"} /></SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

export function Select(props: SelectProps) {
  const options = createMemo(() => props.options, {
    equals: (previous, next) => previous.length === next.length && previous.every((option, index) => {
      const candidate = next[index]
      return option.value === candidate.value && option.label === candidate.label
        && option.description === candidate.description && option.disabled === candidate.disabled
    }),
  })
  const selected = createMemo(() => props.value === undefined
    ? undefined
    : options().find((option) => option.value === props.value) ?? null)

  return (
    <SelectPrimitive.Root<SelectOption>
      data-slot="select"
      options={options()}
      optionValue="value"
      optionTextValue="label"
      optionDisabled="disabled"
      value={selected()}
      defaultValue={options().find((option) => option.value === props.defaultValue)}
      onChange={(option) => option && props.onValueChange?.(option.value)}
      name={props.name}
      disabled={props.disabled}
      required={props.required}
      placeholder={props.placeholder}
      placement={props.placement ?? "bottom-start"}
      sameWidth={!props.listDescription}
      gutter={4}
      itemComponent={SelectItem}
    >
      {/* Keep the hidden form control out of WebKit's scrollable listbox renderer. */}
      <SelectPrimitive.HiddenSelect size={1} />
      <SelectTrigger label={props.label} size={props.size} class={props.class} describedBy={props.describedBy} placeholder={props.placeholder}
        selectOnly={props.selectOnly} openOnType={props.openOnType} includeValueInLabel={props.includeValueInLabel} leadingIcon={props.leadingIcon} />
      <SelectContent description={props.listDescription} />
    </SelectPrimitive.Root>
  )
}
