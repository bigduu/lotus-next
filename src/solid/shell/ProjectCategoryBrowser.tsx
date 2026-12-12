import { createEffect, createMemo, createSignal, For, Show } from "solid-js"
import { agentClient, type SessionSummary } from "@services/chat/AgentService"
import { projectService, type ProjectManifest } from "@services/project"
import { listAllSessionPages } from "@shared/store/appStore/slices/chatSessionSlice/refreshChats"
import { Button } from "../ui/button"
import { ResponsiveDialog, ResponsiveDialogContent, ResponsiveDialogTitle } from "../ui/responsive-dialog"
import { SearchablePicker } from "../ui/searchable-picker"
import { createUiText } from "./uiText"

const batchSize = 32
const categoryPrefix = "name:"
type Inventory = Awaited<ReturnType<typeof projectService.sessionCategories>>

export function ProjectCategoryBrowser(props: {
  project: ProjectManifest
  supported: boolean
  initialCategory?: string | null
  onNewTask?: (category: string | null) => void
  membership: string
  onSelect: (id: string) => void
  onClose: () => void
}) {
  const text = createUiText()
  let resultList: HTMLDivElement | undefined
  const [filter, setFilter] = createSignal(props.initialCategory === undefined ? "all" : props.initialCategory === null ? "none" : categoryPrefix + props.initialCategory)
  const [revision, setRevision] = createSignal(0)
  const [inventory, setInventory] = createSignal<Inventory | "failed">()
  const [results, setResults] = createSignal<SessionSummary[] | "failed">()
  const [limit, setLimit] = createSignal(batchSize)
  const projectId = () => props.supported ? props.project.id : null
  const options = createMemo(() => {
    const categories = inventory()
    return [
      { value: "all", label: text("project_category_all") },
      { value: "none", label: text("project_category_none") },
      ...(Array.isArray(categories) ? categories.map(({ name, session_count }) => ({
        value: categoryPrefix + name, label: name, detail: text("project_category_count", { total: session_count }),
      })) : []),
    ]
  })

  createEffect(() => [projectId(), revision(), props.membership] as const, ([id]) => {
    if (!id) return
    const controller = new AbortController()
    // A live category edit can remove the focused result and disable the
    // picker in the same render. Move focus before tearing down the list.
    if (resultList?.contains(document.activeElement)) {
      resultList.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('[data-slot="responsive-dialog-close"]')?.focus({ preventScroll: true })
    }
    setInventory(undefined)
    void projectService.sessionCategories(id, controller.signal).then(
      (categories) => { if (!controller.signal.aborted) setInventory(categories) },
      () => { if (!controller.signal.aborted) setInventory("failed") },
    )
    return () => controller.abort()
  })

  createEffect(() => [projectId(), filter(), revision(), props.membership] as const, ([id, key]) => {
    if (!id) return
    const controller = new AbortController()
    const { signal } = controller
    setResults(undefined)
    setLimit(batchSize)
    const scope = key === "all" ? {} : key === "none" ? { uncategorized: true as const } : { category: key.slice(categoryPrefix.length) }
    void listAllSessionPages({ project_id: id, kind: "root", ...scope }, {
      listSessions: (query) => agentClient.listSessions(query, signal),
    }).then(
      (rows) => { if (!signal.aborted) setResults(rows) },
      () => { if (!signal.aborted) setResults("failed") },
    )
    return () => controller.abort()
  })

  const rows = () => {
    const value = results()
    return Array.isArray(value) ? value : []
  }
  return (
    <ResponsiveDialog open onOpenChange={(open) => { if (!open) props.onClose() }}>
      <ResponsiveDialogContent>
        <div class="flex min-h-0 flex-col gap-3 overflow-y-auto p-5">
          <ResponsiveDialogTitle class="break-words pr-8 leading-snug">{text("project_browse_categories")} · {props.project.name}</ResponsiveDialogTitle>
          <Show when={props.supported} fallback={<p role="status">{text("project_category_unsupported")}</p>}>
            <SearchablePicker label={text("project_category")} searchLabel={text("project_category_search")}
              options={options()} value={filter()}
              selectedLabel={filter().startsWith(categoryPrefix) ? filter().slice(categoryPrefix.length) : undefined}
              onSelect={setFilter} disabled={!Array.isArray(inventory())} />
            <Show when={filter() !== "all" && Array.isArray(inventory())}>
              <Show when={props.onNewTask} fallback={<p class="text-xs text-muted-foreground">{text("quick_unavailable")}</p>}>
                <Button variant="outline" onClick={() => props.onNewTask?.(filter() === "none" ? null : filter().slice(categoryPrefix.length))}>
                  {text("quick_in_category")}
                </Button>
              </Show>
            </Show>
            <Show when={inventory() === "failed" || results() === "failed"} fallback={
              <Show when={inventory() && results()} fallback={<p role="status">{text("project_category_loading")}</p>}>
                <p role="status" class="text-sm text-muted-foreground">
                  {rows().length ? text("project_category_matches", { total: rows().length }) : text("project_category_empty")}
                </p>
                <div ref={(element) => { resultList = element }} class="min-h-0 max-h-[50dvh] space-y-1 overflow-y-auto overscroll-contain">
                  <For each={rows().slice(0, limit())} keyed={(session) => session.id}>{(row) => (
                    <button type="button" class="block w-full break-words rounded-md px-3 py-2 text-left text-sm hover:bg-muted focus-visible:ring-2 ring-inset focus-visible:ring-ring"
                      onClick={() => props.onSelect(row().id)}>{row().title || row().id}</button>
                  )}</For>
                  <Show when={limit() < rows().length}>
                    <Button variant="outline" onClick={() => setLimit((value) => value + batchSize)}>{text("picker_show_more")}</Button>
                  </Show>
                </div>
              </Show>
            }>
              <p role="alert">{text("project_category_error")}</p>
              <Button variant="outline" onClick={() => setRevision((value) => value + 1)}>{text("retry_b8784c8d")}</Button>
            </Show>
          </Show>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
