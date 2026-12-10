import { createSignal, createUniqueId, For, Show } from "solid-js"
import { Check, ChevronDown, RefreshCw, Search, X } from "@lucide/solid"
import { cn } from "@/lib/utils"
import type { WorkflowCatalogEntry } from "@services/command/workflowCatalog"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "../../ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover"

export const workflowEntryKey = (entry: WorkflowCatalogEntry) => `${entry.source}:${entry.id}:${entry.revision}`

export function WorkflowPicker(props: {
  label: string
  entries: readonly WorkflowCatalogEntry[]
  selection: WorkflowCatalogEntry | null
  loading: boolean
  loadFailed: boolean
  disabled?: boolean
  unavailableReason: (entry: WorkflowCatalogEntry) => string | null
  onSelect: (entry: WorkflowCatalogEntry) => void
  onClear?: () => void
  onRefresh?: () => void
}) {
  const text = createUiText()
  const detailId = createUniqueId()
  const [open, setOpen] = createSignal(false)
  let trigger: HTMLButtonElement | undefined
  const source = (entry: WorkflowCatalogEntry) => text(`workflow_picker_source_${entry.source}`)
  const detail = (entry: WorkflowCatalogEntry) => `${source(entry)} · r${entry.revision}`
  const selectedKey = () => props.selection ? workflowEntryKey(props.selection) : undefined
  const hasEntries = () => !props.loading && !props.loadFailed && props.entries.length > 0
  const CatalogStatus = () => (
    <Show when={props.loadFailed} fallback={
      <Show when={props.loading} fallback={
        <Show when={!props.entries.length}>
          <p class="text-xs text-muted-foreground">{text("workflow_run_no_definitions")}</p>
        </Show>
      }>
        <p role="status" class="text-xs text-muted-foreground">{text("workflow_run_loading")}</p>
      </Show>
    }>
      <p role="alert" class="text-xs text-destructive">{text("workflow_run_catalog_unavailable")}</p>
    </Show>
  )

  return (
    <div class="min-w-0 flex-1 space-y-1.5">
      <div class="flex items-start gap-1.5">
        <Popover open={open()} onOpenChange={setOpen} placement="bottom-start">
          <PopoverTrigger ref={(node: HTMLButtonElement) => { trigger = node }} type="button"
            aria-label={props.label} aria-describedby={props.selection ? detailId : undefined}
            disabled={props.disabled || (!open() && !hasEntries())}
            class="button-interaction flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md border bg-background px-3 py-1 text-start text-sm outline-none hover:bg-accent disabled:opacity-50">
            <Show when={props.selection} fallback={<span class="min-w-0 flex-1 truncate">{props.label}</span>}>{(entry) => (
              <span id={detailId} class="min-w-0 flex-1" title={`${entry().name} · ${detail(entry())}`}>
                <span class="block truncate font-medium">{entry().name}</span>
                <span class="block truncate text-xs text-muted-foreground">{detail(entry())}</span>
              </span>
            )}</Show>
            <ChevronDown aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
          </PopoverTrigger>
          <PopoverContent aria-label={props.label}
            class="flex w-80 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl p-0 shadow-xl"
            style={{ "max-height": "min(21rem, var(--kb-popper-content-available-height, 100dvh))" }}>
            <Show when={open()}>
              <Command label={text("workflow_picker_search")} defaultValue={selectedKey()} autoHighlight={false}
                class="min-h-0">
                <div class="flex shrink-0 items-center gap-2 border-b px-3">
                  <Search aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
                  <CommandInput placeholder={text("workflow_picker_search")} class="h-9 min-w-0" />
                </div>
                <CommandList label={props.label} class="min-h-0 overscroll-y-contain p-1">
                  <Show when={hasEntries()}>
                    <For each={props.entries} keyed={workflowEntryKey}>{(entry) => {
                      const key = () => workflowEntryKey(entry())
                      const reason = () => props.unavailableReason(entry())
                      return (
                        <CommandItem value={key()}
                          keywords={[entry().name, entry().id, detail(entry()), `${entry().name} r${entry().revision}`]}
                          disabled={props.disabled || reason() !== null}
                          class="gap-2 rounded-lg px-2.5 py-1.5"
                          style={{ opacity: reason() ? 1 : undefined }}
                          onSelect={() => { props.onSelect(entry()); setOpen(false) }}>
                          <span class="min-w-0 flex-1 break-words">
                            <span class={cn("block text-sm font-medium", reason() && "text-muted-foreground")}>{entry().name}</span>
                            <span class="block text-xs text-muted-foreground">{detail(entry())}</span>
                            <Show when={reason()}>{(message) => (
                              <span class="block text-xs text-muted-foreground">{message()}</span>
                            )}</Show>
                          </span>
                          <Show when={key() === selectedKey()}>
                            <Check aria-hidden="true" class="size-4 shrink-0 text-primary" />
                          </Show>
                        </CommandItem>
                      )
                    }}</For>
                  </Show>
                </CommandList>
                <Show when={hasEntries()} fallback={<div class="px-3 pb-3"><CatalogStatus /></div>}>
                  <CommandEmpty class="px-3 pb-3 text-xs text-muted-foreground">
                    {text("no_matching_catalog_workflows_de80e22d")}
                  </CommandEmpty>
                </Show>
              </Command>
            </Show>
          </PopoverContent>
        </Popover>
        <Show when={props.onClear && props.selection}>
          <Button type="button" variant="ghost" size="icon" disabled={props.disabled}
            aria-label={text("workflow_picker_clear")} title={text("workflow_picker_clear")}
            onClick={() => { props.onClear?.(); trigger?.focus({ preventScroll: true }) }}>
            <X aria-hidden="true" />
          </Button>
        </Show>
        <Show when={props.onRefresh}>
          <Button type="button" variant="ghost" size="icon" disabled={props.disabled || props.loading}
            aria-label={text("workflow_run_refresh")} title={text("workflow_run_refresh")} onClick={() => props.onRefresh?.()}>
            <RefreshCw aria-hidden="true" />
          </Button>
        </Show>
      </div>
      <Show when={!open()}><CatalogStatus /></Show>
    </div>
  )
}
