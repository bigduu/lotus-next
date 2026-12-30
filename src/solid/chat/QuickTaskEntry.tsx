import { createEffect, createMemo, createSignal, createUniqueId, Show } from "solid-js"
import { ArrowUp } from "@lucide/solid"
import { appStore } from "@shared/store/appStore/state"
import { projectService, type ProjectManifest } from "@services/project"
import { normalizeCategory } from "@services/chat/sessionCategory"
import type { Classification } from "@services/chat/quickTaskCreation"
import { createUiText } from "../shell/uiText"
import { createStoreSelector } from "../state/createStoreSelector"
import { Button } from "../ui/button"
import { Input } from "../ui/input"
import { SearchablePicker } from "../ui/searchable-picker"
import { projectPickerOption } from "../workspace/pickerOptions"
import { composerControlClassName } from "@/lib/composer/composerStyles"

export type TaskChoice = Classification | { kind: "new"; name: string }
export type QuickEntry = {
  projectId: string | null
  choice: TaskChoice
  projects: Record<string, ProjectManifest>
  disabled: boolean
  deliveryPending: boolean
  onChange: (project: string, choice: TaskChoice) => void
  onSubmit: () => void
  onOpen: (id: string, project: string | null) => void
  membership: string
}
export const classification = (choice: TaskChoice): Classification | undefined => {
  if (choice.kind !== "new") return choice
  const category = normalizeCategory(choice.name)
  return category ? { kind: "fixed", category } : undefined
}

export function QuickPath(props: { entry: QuickEntry }) {
  const text = createUiText()
  const input = () => props.entry
  const project = createMemo(() => input().projectId)
  const choice = () => input().choice
  const options = createMemo(() => Object.values(input().projects)
    .filter((item) => item.status === "active" && item.project_path_status === "configured")
    .map(projectPickerOption))
  const [categories, setCategories] = createSignal<string[]>()
  const [failed, setFailed] = createSignal(false)
  const [retry, setRetry] = createSignal(0)
  createEffect(() => [project(), retry(), input().membership] as const, ([id]) => {
    setCategories(undefined)
    setFailed(false)
    if (!id) return
    const controller = new AbortController()
    void projectService.sessionCategories(id, controller.signal).then(
      (rows) => { if (!controller.signal.aborted) setCategories(rows.map((item) => item.name)) },
      () => { if (!controller.signal.aborted) setFailed(true) },
    )
    return () => controller.abort()
  })
  const selected = () => {
    const value = choice()
    return value.kind !== "fixed" ? value.kind : value.category === null ? "none" : "name:" + value.category
  }
  const names = createMemo(() => [
    { value: "automatic", label: text("quick_auto"), pinned: true },
    { value: "none", label: text("project_category_none") },
    { value: "new", label: text("category_new") },
    ...(categories() ?? []).map((name) => ({ value: "name:" + name, label: name })),
  ])
  const change = (value: TaskChoice) => {
    const id = project()
    if (id && !input().disabled) input().onChange(id, value)
  }
  return <>
    <div class="flex min-w-0 flex-1 items-center gap-1">
      <SearchablePicker label={text("quick_project")} searchLabel={text("picker_search_projects")}
        options={options()} value={project() ?? ""} disabled={input().disabled}
        selectedLabel={project() ? input().projects[project()!]?.name ?? text("unknown_project_9714067d") : text("unassigned_52496e5a")}
        triggerClass={composerControlClassName} onSelect={(id) => { if (id !== project()) input().onChange(id, { kind: "automatic" }) }} />
      <span class="text-xs text-muted-foreground">/</span>
      <SearchablePicker label={text("quick_category")} searchLabel={text("project_category_search")}
        options={names()} value={selected()} disabled={!project() || input().disabled || !categories()}
        selectedLabel={selected().startsWith("name:") ? selected().slice(5) : undefined}
        triggerClass={composerControlClassName}
        onSelect={(value) => change(value === "automatic" ? { kind: "automatic" } : value === "new"
          ? { kind: "new", name: "" } : { kind: "fixed", category: value === "none" ? null : value.slice(5) })} />
    </div>
    <Show when={failed()}>
      <button type="button" class="text-xs text-destructive" onClick={() => setRetry((n) => n + 1)}>{text("project_category_error")}</button>
    </Show>
    <Show when={choice().kind === "new"}>
      <Input aria-label={text("category_name")} placeholder={text("category_name")} disabled={input().disabled}
        value={(choice() as { name: string }).name} aria-invalid={classification(choice()) ? "false" : "true"}
        onKeyDown={(event) => { if (event.key === "Escape" && !event.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          change({ kind: "automatic" })
        } }}
        onInput={(event) => change({ kind: "new", name: event.currentTarget.value })} />
      <Show when={!classification(choice())}><span class="text-xs text-muted-foreground">{text("category_rules")}</span></Show>
    </Show>
  </>
}

export function QuickTaskEntry(props: { entry: QuickEntry }) {
  const text = createUiText()
  const notice = createUniqueId()
  const describedBy = () => props.entry.deliveryPending || !props.entry.projectId ? notice : undefined
  const content = createStoreSelector(appStore, (state) => state.inputStates[""]?.content ?? "")
  const enabled = () => !props.entry.disabled && !!content().trim() && !!props.entry.projectId && !!classification(props.entry.choice)
  let composing = false
  return <div data-quick-task="" class="mx-2 mb-2 min-w-0 rounded-xl border bg-background p-2">
    <QuickPath entry={props.entry} />
    <div class="flex items-center gap-1">
      <textarea aria-label={text("quick_task")} aria-describedby={describedBy()} placeholder={text("quick_task")}
        rows={2} style={{ "max-height": "7rem", "field-sizing": "content" }} disabled={props.entry.disabled}
        class="min-w-0 flex-1 resize-none rounded-md bg-transparent px-2 py-1 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={content()} onInput={(event) => {
          const entry = props.entry
          if (entry.disabled) return
          if (entry.projectId) entry.onChange(entry.projectId, entry.choice)
          appStore.getState().setInputContent("", event.currentTarget.value)
        }}
        onCompositionStart={() => { composing = true }} onCompositionEnd={() => { composing = false }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.isComposing || composing || event.keyCode === 229) return
          event.preventDefault()
          if (enabled()) props.entry.onSubmit()
        }} />
      <Button size="icon" aria-label={text("quick_start")} aria-describedby={describedBy()} title={text("quick_start")}
        disabled={!enabled()} onClick={() => props.entry.onSubmit()}><ArrowUp class="size-4" /></Button>
    </div>
    <Show when={describedBy()}>
      <p id={notice} role="status" class="px-2 text-xs text-muted-foreground">
        {props.entry.deliveryPending ? text("new_session_c57c30bc") + " · " + text("desktop_uncertain") : text("quick_choose_project")}
      </p>
    </Show>
  </div>
}
