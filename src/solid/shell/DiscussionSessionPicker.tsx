import { Check, ChevronDown, Search } from "@lucide/solid"
import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js"
import type { DiscussionBinding } from "@services/discussions"
import type { ProjectManifest } from "@services/project"
import type { ChatItem } from "@shared/types/chatMessages"
import { getProjectSections, type ProjectSectionPreferences } from "@/lib/projectSidebarPreferences"
import { isCommandComposing } from "@/lib/commandComposition"
import { Button } from "../ui/button"
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "../ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover"
import { SearchablePicker } from "../ui/searchable-picker"
import {
  discussionOriginProject, discussionSessionPageSize, findDiscussionSessions,
  type DiscussionSessionChoice,
} from "./discussionSessionChoices"
import { createUiText } from "./uiText"

const all = "all"
const none = "none"
const scopeValue = (id: string) => `id:${id}`
const readScope = (value: string) => value === all ? undefined : value === none ? null : value.slice(3)

export function DiscussionSessionPicker(props: {
  binding: DiscussionBinding
  sessions: readonly ChatItem[]
  projects: Record<string, ProjectManifest>
  preferences: ProjectSectionPreferences
  choices: readonly DiscussionSessionChoice[]
  currentId?: string
  selectedId?: string
  disabled?: boolean
  onSelect: (id: string) => void
}) {
  const text = createUiText()
  const previewId = createUniqueId()
  const [projectOverride, setProjectOverride] = createSignal<string>()
  const [sectionScope, setSectionScope] = createSignal(all)
  const [query, setQuery] = createSignal("")
  const [page, setPage] = createSignal(0)
  const [open, setOpen] = createSignal(true)
  let input: HTMLInputElement | undefined

  const origin = createMemo(() => discussionOriginProject(props.binding, props.sessions, props.projects))
  const projectScope = () => {
    const known = origin()
    return projectOverride() ?? (known ? scopeValue(known) : all)
  }
  const projectId = () => readScope(projectScope())
  const projectOptions = createMemo(() => {
    const options = new Map<string, string>()
    const known = origin()
    if (known) options.set(known, props.projects[known]!.name)
    for (const choice of props.choices) {
      if (choice.projectId) options.set(choice.projectId, choice.projectName ?? choice.projectId)
    }
    return [
      { value: all, label: text("discussion_session_all_projects") },
      ...(props.choices.some(choice => choice.projectId === null)
        ? [{ value: none, label: text("discussion_session_no_project") }] : []),
      ...[...options].sort((a, b) => a[1].localeCompare(b[1])).map(([id, label]) => ({ value: scopeValue(id), label })),
    ]
  })
  const sections = createMemo(() => {
    const project = projectId()
    return project ? getProjectSections(props.preferences, project, props.projects[project]?.section) : []
  })
  const sectionOptions = () => [
    { value: all, label: text("discussion_session_all_sections") },
    { value: none, label: text("discussion_session_no_section") },
    ...sections().map(section => ({ value: scopeValue(section.id), label: section.name })),
  ]
  const matches = createMemo(() => findDiscussionSessions(props.choices, query(), projectId(),
    projectId() && sections().length ? readScope(sectionScope()) : undefined, props.currentId))
  const pages = () => Math.max(1, Math.ceil(matches().length / discussionSessionPageSize))
  const pageIndex = () => Math.min(page(), pages() - 1)
  const shown = () => matches().slice(pageIndex() * discussionSessionPageSize, (pageIndex() + 1) * discussionSessionPageSize)
  const selected = () => props.choices.find(choice => choice.id === props.selectedId)
  const outsideCurrent = () => !query().trim() && !matches().some(choice => choice.id === props.currentId)
    ? props.choices.find(choice => choice.id === props.currentId)
    : undefined
  const context = (option: DiscussionSessionChoice) => {
    const where = discussionSessionLocation(option, text)
    const ambiguous = props.choices.some(other => other.id !== option.id && other.title === option.title
      && other.projectId === option.projectId && other.sectionId === option.sectionId)
    return [where, option.id === props.currentId ? text("discussion_session_current") : "", ambiguous ? option.id : ""]
      .filter(Boolean).join(" · ")
  }
  const choose = (id: string) => {
    if (props.disabled || !props.choices.some(choice => choice.id === id)) return
    props.onSelect(id)
    setOpen(false)
  }
  const movePage = (offset: number) => {
    setPage(pageIndex() + offset)
    input?.focus({ preventScroll: true })
  }

  return <div class="grid min-w-0 gap-2">
    <div class={sections().length ? "grid grid-cols-2 gap-2" : "grid gap-2"}>
      <SearchablePicker label={text("discussion_session_filter_project")} searchLabel={text("discussion_session_find_project")}
        value={projectScope()} options={projectOptions()} disabled={props.disabled}
        onSelect={value => { setProjectOverride(value); setSectionScope(all); setPage(0) }} />
      <Show when={sections().length}>
        <SearchablePicker label={text("discussion_session_filter_section")} searchLabel={text("discussion_session_find_section")}
          value={sectionScope()} options={sectionOptions()} disabled={props.disabled} onSelect={value => { setSectionScope(value); setPage(0) }} />
      </Show>
    </div>
    <Popover open={open() && !props.disabled} onOpenChange={setOpen} placement="bottom-start" fitViewport>
      <PopoverTrigger type="button" aria-label={text("discussion_session")} disabled={props.disabled}
        aria-describedby={selected() ? previewId : undefined}
        class="button-interaction flex min-h-9 w-full min-w-0 items-center gap-2 rounded-md border bg-background px-3 py-1 text-start text-sm outline-none hover:bg-accent disabled:opacity-50">
        <span class="min-w-0 flex-1 truncate">{selected()?.title || text("discussion_session_choose_existing")}</span>
        <ChevronDown aria-hidden="true" class="size-3 shrink-0 opacity-60" />
      </PopoverTrigger>
      <PopoverContent aria-label={text("discussion_session_search")} clipToViewport
        class="flex w-80 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl p-0 shadow-xl"
        style={{ "max-height": "min(21rem, var(--kb-popper-content-available-height, 100dvh))" }}
        onEscapeKeyDown={event => { if (isCommandComposing(event)) event.preventDefault() }}
        onOpenAutoFocus={event => { if (input) { event.preventDefault(); input.focus({ preventScroll: true }) } }}>
        <Command label={text("discussion_session_search")} shouldFilter={false} autoHighlight={false} class="min-h-0"
          onKeyDown={event => {
            if (!isCommandComposing(event) && event.target === input && event.key === "Enter" && !shown().length) event.preventDefault()
          }}>
          <div class="flex shrink-0 items-center gap-2 border-b px-3">
            <Search aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
            <CommandInput ref={node => { input = node }} value={query()} placeholder={text("discussion_session_search")} class="h-9 min-w-0"
              onValueChange={value => { setQuery(value); setPage(0) }} />
          </div>
          <CommandList label={text("discussion_session")} class="min-h-0 overscroll-y-contain p-1">
            <For each={shown()} keyed={option => option.id}>{option => (
              <CommandItem value={option().id} data-discussion-session-option={option().id} class="gap-2 rounded-lg px-2.5 py-1.5"
                onSelect={choose}>
                <span class="min-w-0 flex-1 break-words">
                  <span class="block text-sm font-medium">{option().title || text("new_session_c57c30bc")}</span>
                  <span class="block text-xs text-muted-foreground">{context(option())}</span>
                </span>
                <Show when={props.selectedId === option().id}><Check aria-hidden="true" class="size-4 shrink-0 text-primary" /></Show>
              </CommandItem>
            )}</For>
          </CommandList>
          <CommandEmpty class="px-3 pb-3 text-xs text-muted-foreground">
            {props.choices.length ? text("no_matching_options_e4a57cc0") : text("discussion_session_none_eligible")}
          </CommandEmpty>
          <Show when={outsideCurrent()}>{current => (
            <Button type="button" size="sm" variant="ghost" class="shrink-0" onClick={() => choose(current().id)}>
              {text("discussion_session_use_current", { v0: current().title || text("new_session_c57c30bc") })}
            </Button>
          )}</Show>
          <Show when={pages() > 1}>
            <div class="shrink-0 border-t px-3 py-1">
              <p class="text-xs text-muted-foreground">{text("discussion_session_narrow")}</p>
              <div class="flex items-center justify-between gap-2">
                <Button type="button" variant="ghost" size="sm" disabled={pageIndex() === 0}
                  onClick={() => movePage(-1)}>{text("subagent_previous_page")}</Button>
                <Button type="button" variant="ghost" size="sm" disabled={pageIndex() + 1 >= pages()}
                  onClick={() => movePage(1)}>{text("subagent_next_page")}</Button>
              </div>
            </div>
          </Show>
        </Command>
      </PopoverContent>
    </Popover>
    <Show when={selected()}>{option => (
      <p id={previewId} data-discussion-selected-session={option().id} class="text-sm">
        <span class="block font-medium">{option().title || text("new_session_c57c30bc")}</span>
        <span class="block text-xs text-muted-foreground">{context(option())}</span>
      </p>
    )}</Show>
  </div>
}

export function discussionSessionLocation(option: Pick<DiscussionSessionChoice, "projectId" | "projectName" | "sectionName">,
  text: ReturnType<typeof createUiText>) {
  const project = option.projectName ?? option.projectId ?? text("discussion_session_no_project")
  return option.projectId ? `${project} · ${option.sectionName ?? text("discussion_session_no_section")}` : project
}
